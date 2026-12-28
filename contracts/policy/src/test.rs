extern crate std;

use crate::blend::{Asset, PoolConfig, Price};
use crate::blend::{Positions, Request, Reserve, ReserveConfig, ReserveData, RATE_SCALAR};
use crate::{PolicyContract, PolicyContractClient, PolicyError, PolicyStatus, PolicyTerms};
use shield_types::Market;
use soroban_sdk::{
    contract, contractimpl,
    testutils::{Address as _, Ledger},
    token::{StellarAssetClient, TokenClient},
    Address, Env, Symbol,
};
use soroban_sdk::{map, Vec};

const UNIT: i128 = 10_000_000;
const HOUR: u64 = 3_600;

#[contract]
struct MockGuard;

#[contractimpl]
impl MockGuard {
    pub fn lastprice(env: Env, asset: Asset) -> Price {
        let Asset::Stellar(asset) = asset else {
            panic!()
        };
        Price {
            price: env.storage().instance().get(&asset).unwrap_or(UNIT),
            timestamp: env.ledger().timestamp(),
        }
    }
    pub fn mark(env: Env, asset: Address, price: i128) {
        env.storage().instance().set(&asset, &price);
    }
    pub fn __constructor(env: Env, price: i128) {
        env.storage().instance().set(&0_u32, &price);
    }

    pub fn quote(env: Env, _asset: Symbol) -> (i128, u64) {
        (
            env.storage().instance().get(&0_u32).unwrap(),
            env.ledger().timestamp(),
        )
    }

    pub fn set(env: Env, price: i128) {
        env.storage().instance().set(&0_u32, &price);
    }
}

#[contract]
struct Pool;

#[contractimpl]
impl Pool {
    pub fn set_oracle(env: Env, oracle: Address) {
        env.storage().instance().set(&1u32, &oracle);
    }
    pub fn get_config(env: Env) -> PoolConfig {
        PoolConfig {
            oracle: env.storage().instance().get(&1u32).unwrap(),
            max_positions: 8,
            bstop_rate: 0,
            min_collateral: 0,
            status: 0,
        }
    }
    pub fn start_auction(env: Env, user: Address, max_debt: i128) {
        env.storage().instance().set(&user, &max_debt);
    }
    pub fn get_auction(env: Env, auction_type: u32, user: Address) -> i128 {
        assert_eq!(auction_type, 0);
        env.storage().instance().get(&user).unwrap()
    }
    pub fn set_debt(env: Env, value: i128) {
        env.storage().instance().set(&0u32, &value);
    }
    pub fn get_positions(env: Env, _owner: Address) -> Positions {
        let value = env.storage().instance().get(&0u32).unwrap_or(600 * UNIT);
        Positions {
            collateral: map![&env, (0, 2000 * UNIT)],
            liabilities: map![&env, (3, value)],
            supply: map![&env],
        }
    }
    pub fn get_reserve(env: Env, asset: Address) -> Reserve {
        let index = if env.storage().instance().has(&asset) {
            3
        } else {
            0
        };
        Reserve {
            asset,
            scalar: UNIT,
            config: ReserveConfig {
                index,
                decimals: 7,
                enabled: true,
                c_factor: UNIT as u32,
                l_factor: UNIT as u32,
                max_util: 0,
                r_base: 0,
                r_one: 0,
                r_two: 0,
                r_three: 0,
                reactivity: 0,
                supply_cap: 0,
                util: 0,
            },
            data: ReserveData {
                b_rate: RATE_SCALAR,
                d_rate: RATE_SCALAR,
                b_supply: 0,
                d_supply: 0,
                backstop_credit: 0,
                ir_mod: 0,
                last_time: 0,
            },
        }
    }
    pub fn __constructor(env: Env, usdc: Address) {
        env.storage().instance().set(&usdc, &true);
    }
    pub fn submit(
        env: Env,
        from: Address,
        spender: Address,
        _to: Address,
        requests: Vec<Request>,
    ) -> Positions {
        spender.require_auth();
        from.require_auth();
        let request = requests.first().unwrap();
        assert_eq!(request.request_type, 5);
        TokenClient::new(&env, &request.address).transfer(
            &spender,
            env.current_contract_address(),
            &request.amount,
        );
        let prev = Self::get_positions(env.clone(), from.clone())
            .liabilities
            .get(3)
            .unwrap();
        if let Some(max_debt) = env.storage().instance().get::<_, i128>(&from) {
            let cancel = requests.get(1).unwrap();
            assert_eq!(cancel.request_type, 9);
            assert_eq!(cancel.address, from);
            assert_eq!(cancel.amount, 0);
            env.storage().instance().remove(&from);
            assert!(prev - request.amount <= max_debt);
        } else {
            assert_eq!(requests.len(), 1);
        }
        Self::set_debt(env.clone(), prev - request.amount);
        Self::get_positions(env, from)
    }
}

struct Setup {
    env: Env,
    policy: PolicyContractClient<'static>,
    token: TokenClient<'static>,
    borrower: Address,
    provider: Address,
    settlement_target: Address,
    guard: Address,
    funding_deadline: u64,
    expires_at: u64,
}

fn setup(price: i128) -> Setup {
    setup_trigger(price, 80 * UNIT)
}

fn setup_trigger(price: i128, trigger_price: i128) -> Setup {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().set_timestamp(1_000_000);

    let borrower = Address::generate(&env);
    let provider = Address::generate(&env);
    let token_address = env
        .register_stellar_asset_contract_v2(Address::generate(&env))
        .address();
    let token_admin = StellarAssetClient::new(&env, &token_address);
    let settlement_target = env.register(Pool, (token_address.clone(),));
    token_admin.mint(&borrower, &(1_000 * UNIT));
    token_admin.mint(&provider, &(10_000 * UNIT));

    let guard = env.register(MockGuard, (price,));
    PoolClient::new(&env, &settlement_target).set_oracle(&guard);
    let funding_deadline = env.ledger().timestamp() + HOUR;
    let expires_at = funding_deadline + 24 * HOUR;
    let terms = PolicyTerms {
        borrower: borrower.clone(),
        market: Market {
            pool: settlement_target.clone(),
            collateral: Address::generate(&env),
            payout_asset: token_address.clone(),
            oracle_guard: guard.clone(),
            oracle_asset: Symbol::new(&env, "XLM"),
        },
        trigger_price,
        premium: 10 * UNIT,
        max_payout: 500 * UNIT,
        funding_deadline,
        expires_at,
        expiry_grace_period: HOUR,
    };
    let policy_address = env.register(PolicyContract, (terms,));
    Setup {
        policy: PolicyContractClient::new(&env, &policy_address),
        token: TokenClient::new(&env, &token_address),
        env,
        borrower,
        provider,
        settlement_target,
        guard,
        funding_deadline,
        expires_at,
    }
}

#[test]
fn health_requires_consent_and_unchanged_exposure_and_records_both_sides() {
    let s = setup_trigger(1, -12_000_000);
    let pool = PoolClient::new(&s.env, &s.settlement_target);
    let oracle = MockGuardClient::new(&s.env, &s.guard);
    let xlm = s.policy.get().terms.market.collateral;
    s.policy.deposit_premium();
    assert!(s.policy.try_fund(&s.provider).is_err());
    assert!(s
        .policy
        .try_fund_health(&s.provider, &11_000_000, &15_000_000)
        .is_err());
    s.policy.fund_health(&s.provider, &12_000_000, &15_000_000);
    assert!(s.policy.try_settle().is_err());
    oracle.mark(&xlm, &3_600_000);
    pool.set_debt(&(601 * UNIT));
    assert!(s.policy.try_settle().is_err());
    pool.set_debt(&(600 * UNIT));
    s.policy.settle();
    let (before, after) = s.policy.receipt().unwrap();
    assert_eq!(before.health, Some(12_000_000));
    assert_eq!(after.health, Some(72_000_000));
    assert_eq!(before.debt - after.debt, 500 * UNIT);
}

#[test]
fn health_cannot_pay_after_expiry_or_leave_an_unsafe_loan() {
    let s = setup_trigger(1, -12_000_000);
    let oracle = MockGuardClient::new(&s.env, &s.guard);
    let xlm = s.policy.get().terms.market.collateral;
    s.policy.deposit_premium();
    s.policy.fund_health(&s.provider, &12_000_000, &15_000_000);
    oracle.mark(&xlm, &100_000);
    assert!(s.policy.try_settle().is_err());
    assert_eq!(s.token.balance(&s.policy.address), 500 * UNIT);
    oracle.mark(&xlm, &3_600_000);
    s.env.ledger().set_timestamp(s.expires_at + 1);
    assert!(s.policy.try_settle().is_err());
}

#[test]
fn premium_and_payout_are_fully_collateralized() {
    let s = setup(100 * UNIT);
    let (premium, collateral) = s.policy.payment_refs();
    assert_eq!(premium.address(), s.policy.address);
    assert_eq!(collateral.address(), s.policy.address);
    assert_eq!(premium.id(), Some(1));
    assert_eq!(collateral.id(), Some(2));

    s.policy.deposit_premium();
    assert_eq!(s.policy.get().status, PolicyStatus::AwaitingFunding);
    assert_eq!(s.token.balance(&s.policy.address), 10 * UNIT);

    s.policy.fund(&s.provider);
    MockGuardClient::new(&s.env, &s.guard).set(&(75 * UNIT));
    assert_eq!(s.policy.get().status, PolicyStatus::Active);
    assert_eq!(s.token.balance(&s.policy.address), 500 * UNIT);
    assert_eq!(s.token.balance(&s.provider), 9_510 * UNIT);

    s.policy.settle();
    let policy = s.policy.get();
    assert_eq!(policy.status, PolicyStatus::Triggered);
    assert_eq!(policy.settlement_price, Some(75 * UNIT));
    assert_eq!(s.token.balance(&s.policy.address), 0);
    assert_eq!(s.token.balance(&s.settlement_target), 500 * UNIT);
}

#[test]
fn exercise_clears_a_liquidation_when_repayment_restores_health() {
    let s = setup(100 * UNIT);
    s.policy.deposit_premium();
    s.policy.fund(&s.provider);
    MockGuardClient::new(&s.env, &s.guard).set(&(75 * UNIT));
    let pool = PoolClient::new(&s.env, &s.settlement_target);
    pool.start_auction(&s.borrower, &(150 * UNIT));

    s.policy.settle();
    assert_eq!(s.policy.get().repaid, 500 * UNIT);
    assert!(pool.try_get_auction(&0, &s.borrower).is_err());
    assert_eq!(
        pool.get_positions(&s.borrower).liabilities.get(3),
        Some(100 * UNIT)
    );
}

#[test]
fn insufficient_repayment_preserves_auction_and_collateral() {
    let s = setup(100 * UNIT);
    s.policy.deposit_premium();
    s.policy.fund(&s.provider);
    MockGuardClient::new(&s.env, &s.guard).set(&(75 * UNIT));
    let pool = PoolClient::new(&s.env, &s.settlement_target);
    pool.start_auction(&s.borrower, &(90 * UNIT));

    assert!(s.policy.try_settle().is_err());
    assert_eq!(s.policy.get().status, PolicyStatus::Active);
    assert_eq!(s.token.balance(&s.policy.address), 500 * UNIT);
    assert_eq!(pool.get_auction(&0, &s.borrower), 90 * UNIT);
    assert_eq!(
        pool.get_positions(&s.borrower).liabilities.get(3),
        Some(600 * UNIT)
    );
}

#[test]
fn settlement_rejects_price_above_barrier() {
    let s = setup(81 * UNIT);
    s.policy.deposit_premium();
    s.policy.fund(&s.provider);

    let result = s.policy.try_settle();
    assert_eq!(result, Err(Ok(PolicyError::BarrierNotReached)));
    assert_eq!(s.policy.get().status, PolicyStatus::Active);
    assert_eq!(s.token.balance(&s.policy.address), 500 * UNIT);
}

#[test]
fn provider_recovers_capital_after_expiry_grace_period() {
    let s = setup(100 * UNIT);
    s.policy.deposit_premium();
    s.policy.fund(&s.provider);

    s.env.ledger().set_timestamp(s.expires_at + HOUR + 1);
    s.policy.expire();

    assert_eq!(s.policy.get().status, PolicyStatus::Expired);
    assert_eq!(s.token.balance(&s.policy.address), 0);
    assert_eq!(s.token.balance(&s.provider), 10_010 * UNIT);
}

#[test]
fn borrower_recovers_premium_when_no_provider_funds() {
    let s = setup(100 * UNIT);
    s.policy.deposit_premium();
    assert_eq!(s.token.balance(&s.borrower), 990 * UNIT);

    s.env.ledger().set_timestamp(s.funding_deadline + 1);
    s.policy.cancel_unfunded();

    assert_eq!(s.policy.get().status, PolicyStatus::Cancelled);
    assert_eq!(s.token.balance(&s.borrower), 1_000 * UNIT);
    assert_eq!(s.token.balance(&s.policy.address), 0);
}

#[test]
fn a_funded_policy_cannot_be_settled_twice() {
    let s = setup(100 * UNIT);
    s.policy.deposit_premium();
    s.policy.fund(&s.provider);
    MockGuardClient::new(&s.env, &s.guard).set(&(75 * UNIT));
    s.policy.settle();

    assert_eq!(s.policy.try_settle(), Err(Ok(PolicyError::InvalidStatus)));
}

#[test]
fn guard_price_can_change_before_settlement() {
    let s = setup(100 * UNIT);
    s.policy.deposit_premium();
    s.policy.fund(&s.provider);
    MockGuardClient::new(&s.env, &s.guard).set(&(79 * UNIT));
    s.policy.settle();

    assert_eq!(s.policy.get().settlement_price, Some(79 * UNIT));
}

#[test]
fn repayment_cannot_exceed_remaining_debt() {
    let s = setup(100 * UNIT);
    s.policy.deposit_premium();
    s.policy.fund(&s.provider);
    MockGuardClient::new(&s.env, &s.guard).set(&(79 * UNIT));
    PoolClient::new(&s.env, &s.settlement_target).set_debt(&(100 * UNIT));
    s.policy.settle();
    assert_eq!(s.policy.get().repaid, 100 * UNIT);
    assert_eq!(s.token.balance(&s.provider), 9910 * UNIT);
    assert_eq!(s.token.balance(&s.policy.address), 0);
}

#[test]
fn a_price_first_observed_after_expiry_cannot_trigger() {
    let s = setup(100 * UNIT);
    s.policy.deposit_premium();
    s.policy.fund(&s.provider);
    MockGuardClient::new(&s.env, &s.guard).set(&(79 * UNIT));
    s.env.ledger().set_timestamp(s.expires_at + 1);
    assert_eq!(s.policy.try_settle(), Err(Ok(PolicyError::PolicyExpired)));
}

#[test]
fn closed_debt_and_self_funding_are_rejected() {
    let s = setup(100 * UNIT);
    s.policy.deposit_premium();
    assert_eq!(
        s.policy.try_fund(&s.borrower),
        Err(Ok(PolicyError::SelfFunding))
    );
    PoolClient::new(&s.env, &s.settlement_target).set_debt(&0);
    assert_eq!(
        s.policy.try_fund(&s.provider),
        Err(Ok(PolicyError::InvalidPosition))
    );
}

#[test]
fn a_provider_cannot_fund_a_policy_that_can_already_settle() {
    let s = setup(80 * UNIT);
    s.policy.deposit_premium();
    assert_eq!(
        s.policy.try_fund(&s.provider),
        Err(Ok(PolicyError::BarrierReached))
    );
    assert_eq!(s.token.balance(&s.provider), 10_000 * UNIT);
    MockGuardClient::new(&s.env, &s.guard).set(&(80 * UNIT + 1));
    s.policy.fund(&s.provider);
    assert_eq!(s.policy.get().status, PolicyStatus::Active);
}
