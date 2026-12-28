//! The part of the Blend v2 pool interface this contract calls.
use crate::{PolicyError, PolicyTerms};
use soroban_sdk::{
    auth::{ContractContext, InvokerContractAuthEntry, SubContractInvocation},
    contractclient, contracttype, token, vec, Address, Env, IntoVal, Map, Symbol, Val, Vec,
};

const USER_LIQUIDATION: u32 = 0;
const REPAY: u32 = 5;
const DELETE_LIQUIDATION_AUCTION: u32 = 9;
pub const RATE_SCALAR: i128 = 1_000_000_000_000;

#[contracttype]
#[derive(Clone)]
pub struct Request {
    pub address: Address,
    pub amount: i128,
    pub request_type: u32,
}

#[contracttype]
#[derive(Clone)]
pub struct Positions {
    pub collateral: Map<u32, i128>,
    pub liabilities: Map<u32, i128>,
    pub supply: Map<u32, i128>,
}

#[contracttype]
#[derive(Clone)]
pub struct ReserveConfig {
    pub c_factor: u32,
    pub decimals: u32,
    pub enabled: bool,
    pub index: u32,
    pub l_factor: u32,
    pub max_util: u32,
    pub r_base: u32,
    pub r_one: u32,
    pub r_three: u32,
    pub r_two: u32,
    pub reactivity: u32,
    pub supply_cap: i128,
    pub util: u32,
}

#[contracttype]
#[derive(Clone)]
pub struct ReserveData {
    pub b_rate: i128,
    pub b_supply: i128,
    pub backstop_credit: i128,
    pub d_rate: i128,
    pub d_supply: i128,
    pub ir_mod: i128,
    pub last_time: u64,
}

#[contracttype]
#[derive(Clone)]
pub struct Reserve {
    pub asset: Address,
    pub config: ReserveConfig,
    pub data: ReserveData,
    pub scalar: i128,
}

#[contractclient(name = "PoolClient")]
#[allow(dead_code)]
pub trait Pool {
    fn get_auction(env: Env, auction_type: u32, user: Address) -> Val;
    fn get_reserve(env: Env, asset: Address) -> Reserve;
    fn get_positions(env: Env, address: Address) -> Positions;
    fn submit(
        env: Env,
        from: Address,
        spender: Address,
        to: Address,
        requests: Vec<Request>,
    ) -> Positions;
}

fn debt(env: &Env, terms: &PolicyTerms) -> Result<(u32, i128, i128), PolicyError> {
    let pool = PoolClient::new(env, &terms.market.pool);
    let positions = pool.get_positions(&terms.borrower);
    let collateral = pool.get_reserve(&terms.market.collateral);
    let reserve = pool.get_reserve(&terms.market.payout_asset);
    let index = reserve.config.index;
    let shares = positions.liabilities.get(index).unwrap_or(0);
    if positions
        .collateral
        .get(collateral.config.index)
        .unwrap_or(0)
        <= 0
        || shares <= 0
        || reserve.data.d_rate < RATE_SCALAR
    {
        return Err(PolicyError::InvalidPosition);
    }
    let amount = shares
        .checked_mul(reserve.data.d_rate)
        .and_then(|v| v.checked_add(RATE_SCALAR - 1))
        .ok_or(PolicyError::InvalidPosition)?
        / RATE_SCALAR;
    Ok((index, shares, amount))
}

pub fn validate_position(env: &Env, terms: &PolicyTerms) -> Result<(), PolicyError> {
    if debt(env, terms)?.2 < terms.max_payout {
        return Err(PolicyError::InvalidPosition);
    }
    Ok(())
}

pub fn repay(env: &Env, terms: &PolicyTerms) -> Result<i128, PolicyError> {
    let (index, shares, outstanding) = debt(env, terms)?;
    let amount = outstanding.min(terms.max_payout);
    let market = &terms.market;
    let vault = env.current_contract_address();
    let token = token::Client::new(env, &market.payout_asset);
    let before = token.balance(&vault);
    let pool = PoolClient::new(env, &market.pool);
    let mut requests = vec![
        env,
        Request {
            address: market.payout_asset.clone(),
            amount,
            request_type: REPAY,
        },
    ];
    // Blend traps on a missing auction and checks health after the entire batch.
    if let Ok(Ok(_)) = pool.try_get_auction(&USER_LIQUIDATION, &terms.borrower) {
        requests.push_back(Request {
            address: terms.borrower.clone(),
            amount: 0,
            request_type: DELETE_LIQUIDATION_AUCTION,
        });
    }
    env.authorize_as_current_contract(vec![
        env,
        InvokerContractAuthEntry::Contract(SubContractInvocation {
            context: ContractContext {
                contract: market.payout_asset.clone(),
                fn_name: Symbol::new(env, "transfer"),
                args: (vault.clone(), market.pool.clone(), amount).into_val(env),
            },
            sub_invocations: Vec::new(env),
        }),
    ]);
    let result = pool.submit(&terms.borrower, &vault, &vault, &requests);
    if result.liabilities.get(index).unwrap_or(0) >= shares
        || before - token.balance(&vault) != amount
    {
        return Err(PolicyError::InvalidRepayment);
    }
    Ok(amount)
}
