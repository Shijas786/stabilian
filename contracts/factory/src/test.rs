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
fn published_code_applies_to_new_vaults_and_never_replaces_a_used_tag() {
    let env = Env::default();
    let factory = factory(&env);
    let first = String::from_str(&env, "policy-v1");
    let second = String::from_str(&env, "policy-v2");
    let old = code(&env, &[]);
    let new = code(&env, &[0, 1, 0]);

    assert_eq!(
        factory.try_publish_policy_code(&first, &new),
        Err(Ok(FactoryError::TagInUse))
    );
    assert_eq!(factory.policy_tag(), first);

    factory.publish_policy_code(&second, &new);
    assert_eq!(factory.policy_tag(), second);
    env.as_contract(&factory.address, || {
        assert_eq!(env.executable_refs().get(&first), Some(old.clone()));
        assert_eq!(env.executable_refs().get(&second), Some(new));
    });
    assert_eq!(
        factory.try_publish_policy_code(&first, &old),
        Err(Ok(FactoryError::TagInUse))
    );
}

#[test]
fn only_the_admin_can_publish_code() {
    let env = Env::default();
    let factory = factory(&env);
    let new = code(&env, &[0, 1, 0]);
    env.set_auths(&[]);
    assert!(factory
        .try_publish_policy_code(&String::from_str(&env, "policy-v2"), &new)
        .is_err());
}
