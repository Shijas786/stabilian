use super::*;
use soroban_sdk::{
    testutils::{Address as _, Ledger},
    Bytes, Symbol,
};

// Smallest module Soroban accepts: a header and the environment metadata section.
fn code(env: &Env, tail: &[u8]) -> BytesN<32> {
    let mut wasm = Bytes::from_array(env, &[0, 0x61, 0x73, 0x6d, 1, 0, 0, 0, 0, 30, 17]);
    wasm.extend_from_slice(b"contractenvmetav0");
    wasm.extend_from_slice(&[0, 0, 0, 0, 0, 0, 0, 30, 0, 0, 0, 0]);
    wasm.extend_from_slice(tail);
    env.deployer().upload_contract_wasm(wasm)
}

fn factory(env: &Env) -> PolicyFactoryContractClient<'_> {
    env.mock_all_auths();
    env.ledger().set_timestamp(1_000_000);
    let market = Market {
        pool: Address::generate(env),
        collateral: Address::generate(env),
        payout_asset: Address::generate(env),
        oracle_guard: Address::generate(env),
        oracle_asset: Symbol::new(env, "XLM"),
    };
    let id = env.register(
        PolicyFactoryContract,
        (
            Address::generate(env),
            String::from_str(env, "policy-v1"),
            code(env, &[]),
            market,
        ),
    );
    PolicyFactoryContractClient::new(env, &id)
}

#[test]
fn new_vault_code_waits_until_existing_vaults_have_closed() {
    let env = Env::default();
    let factory = factory(&env);
    let code = code(&env, &[0, 1, 0]);

    assert_eq!(
        factory.try_publish_policy_code(),
        Err(Ok(FactoryError::NothingPending))
    );
    factory.propose_policy_code(&code);
    let effective_at = 1_000_000 + 30 * 86_400;
    assert_eq!(
        factory.pending_policy_code(),
        Some((code.clone(), effective_at))
    );

    env.ledger().set_timestamp(effective_at - 1);
    assert_eq!(
        factory.try_publish_policy_code(),
        Err(Ok(FactoryError::TooEarly))
    );
    env.ledger().set_timestamp(effective_at);
    factory.publish_policy_code();
    assert_eq!(factory.pending_policy_code(), None);
}

#[test]
fn a_proposal_can_be_withdrawn_before_it_applies() {
    let env = Env::default();
    let factory = factory(&env);
    factory.propose_policy_code(&code(&env, &[0, 1, 0]));
    factory.withdraw_policy_code();
    assert_eq!(
        factory.try_publish_policy_code(),
        Err(Ok(FactoryError::NothingPending))
    );
}
