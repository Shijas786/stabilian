#![no_std]

use soroban_sdk::{
    contract, contractclient, contracterror, contractimpl, contracttype, Address, BytesN, Env,
    Symbol, Vec, I256,
};

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum OracleAsset {
    Stellar(Address),
    Other(Symbol),
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PriceData {
    pub price: i128,
    pub timestamp: u64,
}

#[contracttype]
#[derive(Clone)]
pub struct Round {
    pub answer: I256,
    pub timestamp: u64,
    pub round_id: u64,
}

#[contractclient(name = "ChainlinkClient")]
pub trait Chainlink {
    fn latest_round(env: Env, data_id: BytesN<32>, decimals: u32) -> Round;
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum Feed {
    Sep40(OracleAsset),
    Chainlink(BytesN<32>),
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct OracleSource {
    pub oracle: Address,
    pub feed: Feed,
    pub max_age_seconds: u64,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct GuardConfig {
    pub asset: Symbol,
    pub sources: Vec<OracleSource>,
    pub max_deviation_bps: u32,
}

#[contracttype]
enum DataKey {
    Config,
}

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum GuardError {
    AlreadyInitialized = 1,
    InvalidConfig = 2,
    UnknownAsset = 3,
    MissingPrice = 4,
    StalePrice = 5,
    InvalidPrice = 6,
    ExcessiveDeviation = 7,
}

#[contractclient(name = "PriceFeedClient")]
pub trait PriceFeed {
    fn decimals(env: Env) -> u32;
    fn lastprice(env: Env, asset: OracleAsset) -> Option<PriceData>;
}

#[contract]
pub struct OracleGuardContract;

#[contractimpl]
impl OracleGuardContract {
    pub fn __constructor(env: Env, config: GuardConfig) -> Result<(), GuardError> {
        if env.storage().instance().has(&DataKey::Config) {
            return Err(GuardError::AlreadyInitialized);
        }
        validate_config(&config)?;
        env.storage().instance().set(&DataKey::Config, &config);
        Ok(())
    }

    pub fn config(env: Env) -> GuardConfig {
        read_config(&env)
    }

    pub fn price(env: Env, asset: Symbol) -> Result<i128, GuardError> {
        Ok(Self::quote(env, asset)?.0)
    }

    pub fn quote(env: Env, asset: Symbol) -> Result<(i128, u64), GuardError> {
        let config = read_config(&env);
        if asset != config.asset {
            return Err(GuardError::UnknownAsset);
        }
        let now = env.ledger().timestamp();
        let mut latest = 0;
        let mut normalized = Vec::new(&env);
        for source in config.sources.iter() {
            let (data, decimals) = match source.feed {
                Feed::Sep40(asset) => {
                    let client = PriceFeedClient::new(&env, &source.oracle);
                    (
                        client.lastprice(&asset).ok_or(GuardError::MissingPrice)?,
                        client.decimals(),
                    )
                }
                Feed::Chainlink(id) => {
                    let round = ChainlinkClient::new(&env, &source.oracle).latest_round(&id, &18);
                    (
                        PriceData {
                            price: round.answer.to_i128().ok_or(GuardError::InvalidPrice)?,
                            timestamp: round.timestamp,
                        },
                        18,
                    )
                }
            };
            if data.price <= 0 {
                return Err(GuardError::InvalidPrice);
            }
            if data.timestamp > now || now.saturating_sub(data.timestamp) > source.max_age_seconds {
                return Err(GuardError::StalePrice);
            }
            latest = latest.max(data.timestamp);
            let value = normalize_to_seven_decimals(data.price, decimals)?;
            if value == 0 {
                return Err(GuardError::InvalidPrice);
            }
            normalized.push_back(value);
        }
        sort(&mut normalized);
        let median = median(&normalized);
        let min = normalized.first().ok_or(GuardError::MissingPrice)?;
        let max = normalized.last().ok_or(GuardError::MissingPrice)?;
        let spread = max
            .checked_sub(min)
            .and_then(|spread| spread.checked_mul(10_000))
            .ok_or(GuardError::InvalidPrice)?;
        if spread
            > median
                .checked_mul(config.max_deviation_bps as i128)
                .ok_or(GuardError::InvalidPrice)?
        {
            return Err(GuardError::ExcessiveDeviation);
        }
        Ok((median, latest))
    }
}

fn validate_config(config: &GuardConfig) -> Result<(), GuardError> {
    if config.sources.len() < 2
        || config.sources.len() > 7
        || config.max_deviation_bps == 0
        || config.max_deviation_bps > 10_000
    {
        return Err(GuardError::InvalidConfig);
    }
    for (index, source) in config.sources.iter().enumerate() {
        if source.max_age_seconds == 0
            || source.max_age_seconds > 86_400
            || config
                .sources
                .iter()
                .take(index)
                .any(|previous| previous.oracle == source.oracle)
        {
            return Err(GuardError::InvalidConfig);
        }
    }
    Ok(())
}

fn read_config(env: &Env) -> GuardConfig {
    env.storage()
        .instance()
        .get(&DataKey::Config)
        .expect("guard is initialized")
}

fn normalize_to_seven_decimals(price: i128, decimals: u32) -> Result<i128, GuardError> {
    if decimals == 7 {
        return Ok(price);
    }
    if decimals < 7 {
        let factor = 10_i128
            .checked_pow(7 - decimals)
            .ok_or(GuardError::InvalidPrice)?;
        return price.checked_mul(factor).ok_or(GuardError::InvalidPrice);
    }
    let factor = 10_i128
        .checked_pow(decimals - 7)
        .ok_or(GuardError::InvalidPrice)?;
    price.checked_div(factor).ok_or(GuardError::InvalidPrice)
}

fn sort(values: &mut Vec<i128>) {
    let len = values.len();
    let mut i = 1;
    while i < len {
        let mut j = i;
        while j > 0 {
            let left = values.get(j - 1).unwrap();
            let right = values.get(j).unwrap();
            if left <= right {
                break;
            }
            values.set(j - 1, right);
            values.set(j, left);
            j -= 1;
        }
        i += 1;
    }
}

fn median(values: &Vec<i128>) -> i128 {
    let len = values.len();
    if len % 2 == 1 {
        values.get(len / 2).unwrap()
    } else {
        let upper = values.get(len / 2).unwrap();
        let lower = values.get(len / 2 - 1).unwrap();
        lower + (upper - lower) / 2
    }
}

#[cfg(test)]
mod test;
