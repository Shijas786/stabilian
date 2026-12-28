#![no_std]

use soroban_sdk::{contract, contractimpl, symbol_short, token, Address, Env};

// No mint authority or access to policy funds. Only holds donated testnet assets.
#[contract]
pub struct Faucet;

#[contractimpl]
impl Faucet {
    pub fn __constructor(env: Env, xlm: Address, usdc: Address) {
        env.storage()
            .instance()
            .set(&symbol_short!("assets"), &(xlm, usdc));
    }

    pub fn claimed(env: Env, recipient: Address) -> bool {
        env.storage().persistent().has(&recipient)
    }

    pub fn claim(env: Env, recipient: Address) {
        recipient.require_auth();
        assert!(
            !Self::claimed(env.clone(), recipient.clone()),
            "Already claimed"
        );
        env.storage().persistent().set(&recipient, &true);
        let (xlm, usdc): (Address, Address) = env
            .storage()
            .instance()
            .get(&symbol_short!("assets"))
            .unwrap();
        let source = env.current_contract_address();
        token::Client::new(&env, &xlm).transfer(&source, &recipient, &500_000_000);
        token::Client::new(&env, &usdc).transfer(&source, &recipient, &50_000_000);
    }
}

#[cfg(test)]
mod test {
    use super::*;
    use soroban_sdk::testutils::Address as _;

    #[test]
    fn fixed_grant_is_atomic_and_cannot_be_repeated() {
        let env = Env::default();
        env.mock_all_auths();
        let asset = || {
            env.register_stellar_asset_contract_v2(Address::generate(&env))
                .address()
        };
        let xlm = asset();
        let usdc = asset();
        let id = env.register(Faucet, (xlm.clone(), usdc.clone()));
        let client = FaucetClient::new(&env, &id);
        let recipient = Address::generate(&env);
        token::StellarAssetClient::new(&env, &xlm).mint(&id, &1_000_000_000);
        assert!(client.try_claim(&recipient).is_err());
        assert!(!client.claimed(&recipient));
        assert_eq!(token::Client::new(&env, &xlm).balance(&recipient), 0);
        token::StellarAssetClient::new(&env, &usdc).mint(&id, &100_000_000);
        client.claim(&recipient);
        assert!(client.claimed(&recipient));
        assert!(client.try_claim(&recipient).is_err());
        assert_eq!(
            token::Client::new(&env, &xlm).balance(&recipient),
            500_000_000
        );
        assert_eq!(
            token::Client::new(&env, &usdc).balance(&recipient),
            50_000_000
        );
    }
}
