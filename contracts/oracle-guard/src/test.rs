extern crate std;

use crate::{
    Feed, GuardConfig, GuardError, OracleAsset, OracleGuardContract, OracleGuardContractClient,
    OracleSource, PriceData,
};
use soroban_sdk::{contract, contractimpl, testutils::Ledger, Env, Symbol, Vec};

const UNIT: i128 = 10_000_000;

#[contract]
struct MockFeed;

#[contractimpl]
impl MockFeed {
    pub fn __constructor(env: Env, decimals: u32, price: i128, timestamp: u64) {
        env.storage().instance().set(&0_u32, &decimals);
        env.storage()
            .instance()
            .set(&1_u32, &PriceData { price, timestamp });
    }

    pub fn decimals(env: Env) -> u32 {
        env.storage().instance().get(&0_u32).unwrap()
    }

    pub fn lastprice(env: Env, _asset: OracleAsset) -> Option<PriceData> {
        env.storage().instance().get(&1_u32)
    }
}

fn setup(
    first_price: i128,
    first_decimals: u32,
    first_timestamp: u64,
    second_price: i128,
    second_decimals: u32,
    second_timestamp: u64,
) -> (Env, OracleGuardContractClient<'static>) {
    let env = Env::default();
    env.ledger().set_timestamp(1_000_000);
    let first = env.register(MockFeed, (first_decimals, first_price, first_timestamp));
    let second = env.register(MockFeed, (second_decimals, second_price, second_timestamp));
    let asset = OracleAsset::Other(Symbol::new(&env, "XLM"));
    let mut sources = Vec::new(&env);
    sources.push_back(OracleSource {
        oracle: first,
        feed: Feed::Sep40(asset.clone()),
        max_age_seconds: 600,
    });
    sources.push_back(OracleSource {
        oracle: second,
        feed: Feed::Sep40(asset),
        max_age_seconds: 600,
    });
    let guard = env.register(
        OracleGuardContract,
        (GuardConfig {
            asset: Symbol::new(&env, "XLM"),
            sources,
            max_deviation_bps: 300,
        },),
    );
    let client = OracleGuardContractClient::new(&env, &guard);
    (env, client)
}

#[test]
fn returns_median_normalized_to_stellar_precision() {
    let (_env, guard) = setup(100 * UNIT, 7, 999_900, 100_500_000, 6, 999_950);

    assert_eq!(
        guard.quote(&Symbol::new(&guard.env, "XLM")),
        (1_002_500_000, 999_950)
    );
}

#[test]
fn rejects_duplicate_sources() {
    let (_, guard) = setup(UNIT, 7, 999_995, UNIT, 7, 999_995);
    let mut config = guard.config();
    config.sources.set(1, config.sources.first().unwrap());
    assert_eq!(
        super::validate_config(&config),
        Err(GuardError::InvalidConfig)
    );
}

#[test]
fn rejects_future_or_sub_precision_quotes() {
    for (timestamp, price, error) in [
        (1_000_001, UNIT, GuardError::StalePrice),
        (999_950, 1, GuardError::InvalidPrice),
    ] {
        let (_, guard) = setup(UNIT, 7, 999_950, price, 8, timestamp);
        assert_eq!(
            guard.try_price(&Symbol::new(&guard.env, "XLM")),
            Err(Ok(error))
        );
    }
}

#[test]
fn rejects_stale_source() {
    let (_env, guard) = setup(100 * UNIT, 7, 999_000, 100 * UNIT, 7, 999_950);

    assert_eq!(
        guard.try_price(&Symbol::new(&guard.env, "XLM")),
        Err(Ok(GuardError::StalePrice))
    );
}

#[test]
fn rejects_divergent_sources() {
    let (_env, guard) = setup(100 * UNIT, 7, 999_900, 110 * UNIT, 7, 999_950);

    assert_eq!(
        guard.try_price(&Symbol::new(&guard.env, "XLM")),
        Err(Ok(GuardError::ExcessiveDeviation))
    );
}
