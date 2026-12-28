#![no_std]

mod blend;
use shield_types::PolicyTerms;
use soroban_sdk::{
    contract, contractclient, contracterror, contractevent, contractimpl, contracttype, token,
    xdr::{FromXdr, ToXdr},
    Address, Env, MuxedAddress, Symbol,
};

const PREMIUM: u64 = 1;
const COLLATERAL: u64 = 2;

fn payment_address(env: &Env, id: u64) -> MuxedAddress {
    // Protocol 30 SCV_ADDRESS: replace the contract discriminant with
    // SC_ADDRESS_TYPE_MUXED_CONTRACT (5), then insert id before ContractID.
    let contract = env.current_contract_address().to_xdr(env);
    let mut value = contract.slice(..8);
    value.set(7, 5);
    value.extend_from_slice(&id.to_be_bytes());
    value.append(&contract.slice(8..));
    MuxedAddress::from_xdr(env, &value).unwrap()
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum PolicyStatus {
    AwaitingPremium,
    AwaitingFunding,
    Active,
    Triggered,
    Expired,
    Cancelled,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Policy {
    pub terms: PolicyTerms,
    pub provider: Option<Address>,
    pub status: PolicyStatus,
    pub created_at: u64,
    pub funded_at: Option<u64>,
    pub settled_at: Option<u64>,
    pub settlement_price: Option<i128>,
    pub repaid: i128,
}

#[contracttype]
enum DataKey {
    Policy,
    Baseline,
    Receipt,
}

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum PolicyError {
    AlreadyInitialized = 1,
    InvalidAmount = 2,
    InvalidTimeline = 3,
    InvalidTrigger = 4,
    InvalidStatus = 5,
    FundingClosed = 6,
    PolicyExpired = 7,
    BarrierNotReached = 8,
    TooEarly = 9,
    InvalidPosition = 10,
    InvalidRepayment = 11,
    SelfFunding = 12,
    InvalidQuote = 13,
    ExposureChanged = 14,
    BarrierReached = 15,
}

#[contractclient(name = "OracleGuardClient")]
pub trait OracleGuard {
    fn quote(env: Env, asset: Symbol) -> (i128, u64);
}

#[contractevent]
pub struct PremiumDeposited {
    #[topic]
    pub borrower: Address,
    pub premium: i128,
}

#[contractevent]
pub struct PolicyFunded {
    #[topic]
    pub provider: Address,
    pub payout: i128,
    pub premium: i128,
}

#[contractevent]
pub struct PolicyTriggered {
    #[topic]
    pub settlement_target: Address,
    pub payout: i128,
    pub price: i128,
    pub refunded: i128,
}

#[contractevent]
pub struct PolicyExpired {
    #[topic]
    pub provider: Address,
    pub refunded: i128,
}

#[contractevent]
pub struct PolicyCancelled {
    #[topic]
    pub borrower: Address,
    pub refunded: i128,
}

#[contract]
pub struct PolicyContract;

#[contractimpl]
impl PolicyContract {
    pub fn __constructor(env: Env, terms: PolicyTerms) -> Result<(), PolicyError> {
        if env.storage().instance().has(&DataKey::Policy) {
            return Err(PolicyError::AlreadyInitialized);
        }
        if terms.premium <= 0 || terms.max_payout <= terms.premium {
            return Err(PolicyError::InvalidAmount);
        }
        // The existing factory forwards a signed i128. Positive = USD,
        // negative = Blend health in seven decimals, with a distinct fund call.
        if terms.trigger_price <= 0 && !(-20_000_000..=-10_000_001).contains(&terms.trigger_price) {
            return Err(PolicyError::InvalidTrigger);
        }
        let now = env.ledger().timestamp();
        if terms.funding_deadline <= now
            || terms.expires_at <= terms.funding_deadline
            || terms.expiry_grace_period == 0
            || terms.expiry_grace_period > 86_400
            || terms.expires_at.saturating_sub(now) > 24 * 86_400
        {
            return Err(PolicyError::InvalidTimeline);
        }
        let policy = Policy {
            terms,
            provider: None,
            status: PolicyStatus::AwaitingPremium,
            created_at: now,
            funded_at: None,
            settled_at: None,
            settlement_price: None,
            repaid: 0,
        };
        write_policy(&env, &policy);
        Ok(())
    }

    pub fn get(env: Env) -> Policy {
        read_policy(&env)
    }

    pub fn payment_refs(env: Env) -> (MuxedAddress, MuxedAddress) {
        (
            payment_address(&env, PREMIUM),
            payment_address(&env, COLLATERAL),
        )
    }

    pub fn deposit_premium(env: Env) -> Result<(), PolicyError> {
        let mut policy = read_policy(&env);
        if policy.status != PolicyStatus::AwaitingPremium {
            return Err(PolicyError::InvalidStatus);
        }
        if env.ledger().timestamp() > policy.terms.funding_deadline {
            return Err(PolicyError::FundingClosed);
        }
        policy.terms.borrower.require_auth();
        blend::validate_position(&env, &policy.terms)?;
        token::Client::new(&env, &policy.terms.market.payout_asset).transfer(
            &policy.terms.borrower,
            payment_address(&env, PREMIUM),
            &policy.terms.premium,
        );
        policy.status = PolicyStatus::AwaitingFunding;
        write_policy(&env, &policy);
        PremiumDeposited {
            borrower: policy.terms.borrower,
            premium: policy.terms.premium,
        }
        .publish(&env);
        Ok(())
    }

    pub fn fund(env: Env, provider: Address) -> Result<(), PolicyError> {
        let terms = read_policy(&env).terms;
        if terms.trigger_price <= 0 {
            return Err(PolicyError::InvalidTrigger);
        }
        // A provider must never lock USDC into a vault the borrower can already settle.
        let market = &terms.market;
        let (price, _) =
            OracleGuardClient::new(&env, &market.oracle_guard).quote(&market.oracle_asset);
        if price <= terms.trigger_price {
            return Err(PolicyError::BarrierReached);
        }
        fund(env, provider)
    }

    pub fn fund_health(
        env: Env,
        provider: Address,
        trigger: i128,
        minimum: i128,
    ) -> Result<(), PolicyError> {
        let terms = read_policy(&env).terms;
        if trigger <= 0 || terms.trigger_price != -trigger || minimum <= trigger {
            return Err(PolicyError::InvalidTrigger);
        }
        let baseline = blend::risk(&env, &terms)?;
        if baseline.health.unwrap_or(0) < minimum {
            return Err(PolicyError::InvalidPosition);
        }
        env.storage().instance().set(&DataKey::Baseline, &baseline);
        fund(env, provider)
    }

    pub fn risk(env: Env) -> Result<blend::Risk, PolicyError> {
        let current = blend::risk(&env, &read_policy(&env).terms)?;
        if let Some(base) = env
            .storage()
            .instance()
            .get::<_, blend::Risk>(&DataKey::Baseline)
        {
            if current.collateral_shares < base.collateral_shares
                || current.debt_shares > base.debt_shares
            {
                return Err(PolicyError::ExposureChanged);
            }
        }
        Ok(current)
    }

    pub fn receipt(env: Env) -> Option<(blend::Risk, blend::Risk)> {
        env.storage().instance().get(&DataKey::Receipt)
    }
}

fn fund(env: Env, provider: Address) -> Result<(), PolicyError> {
    let mut policy = read_policy(&env);
    if policy.status != PolicyStatus::AwaitingFunding {
        return Err(PolicyError::InvalidStatus);
    }
    let now = env.ledger().timestamp();
    if now > policy.terms.funding_deadline {
        return Err(PolicyError::FundingClosed);
    }
    provider.require_auth();
    if provider == policy.terms.borrower {
        return Err(PolicyError::SelfFunding);
    }
    blend::validate_position(&env, &policy.terms)?;
    let token = token::Client::new(&env, &policy.terms.market.payout_asset);
    token.transfer(
        &provider,
        payment_address(&env, COLLATERAL),
        &policy.terms.max_payout,
    );
    token.transfer(
        &env.current_contract_address(),
        &provider,
        &policy.terms.premium,
    );
    policy.provider = Some(provider.clone());
    policy.status = PolicyStatus::Active;
    policy.funded_at = Some(now);
    write_policy(&env, &policy);
    PolicyFunded {
        provider,
        payout: policy.terms.max_payout,
        premium: policy.terms.premium,
    }
    .publish(&env);
    Ok(())
}

#[contractimpl]
impl PolicyContract {
    pub fn settle(env: Env) -> Result<(), PolicyError> {
        let mut policy = read_policy(&env);
        if policy.status != PolicyStatus::Active {
            return Err(PolicyError::InvalidStatus);
        }
        let now = env.ledger().timestamp();
        let settlement_deadline = policy
            .terms
            .expires_at
            .saturating_add(policy.terms.expiry_grace_period);
        if now > settlement_deadline {
            return Err(PolicyError::PolicyExpired);
        }
        policy.terms.borrower.require_auth();
        let market = &policy.terms.market;
        let trigger = policy.terms.trigger_price;
        let (price, before) = if trigger < 0 {
            // A live health reading cannot attest to a past crossing during grace.
            if now > policy.terms.expires_at {
                return Err(PolicyError::PolicyExpired);
            }
            let risk = Self::risk(env.clone())?;
            if risk.health.ok_or(PolicyError::InvalidPosition)? > -trigger {
                return Err(PolicyError::BarrierNotReached);
            }
            (risk.xlm, Some(risk))
        } else {
            let (price, latest) =
                OracleGuardClient::new(&env, &market.oracle_guard).quote(&market.oracle_asset);
            if latest > policy.terms.expires_at {
                return Err(PolicyError::PolicyExpired);
            }
            if price > trigger {
                return Err(PolicyError::BarrierNotReached);
            }
            (price, None)
        };
        policy.repaid = blend::repay(&env, &policy.terms)?;
        if let Some(before) = before {
            let after = blend::risk(&env, &policy.terms)?;
            if after.debt >= before.debt || after.health.is_some_and(|h| h < 10_000_000) {
                return Err(PolicyError::InvalidRepayment);
            }
            env.storage()
                .instance()
                .set(&DataKey::Receipt, &(before, after));
        }
        let refunded = policy.terms.max_payout - policy.repaid;
        if refunded > 0 {
            token::Client::new(&env, &market.payout_asset).transfer(
                &env.current_contract_address(),
                policy.provider.as_ref().ok_or(PolicyError::InvalidStatus)?,
                &refunded,
            );
        }
        policy.status = PolicyStatus::Triggered;
        policy.settled_at = Some(now);
        policy.settlement_price = Some(price);
        write_policy(&env, &policy);
        PolicyTriggered {
            settlement_target: policy.terms.market.pool,
            payout: policy.repaid,
            price,
            refunded,
        }
        .publish(&env);
        Ok(())
    }

    pub fn expire(env: Env) -> Result<(), PolicyError> {
        let mut policy = read_policy(&env);
        if policy.status != PolicyStatus::Active {
            return Err(PolicyError::InvalidStatus);
        }
        let unlock_at = policy
            .terms
            .expires_at
            .saturating_add(policy.terms.expiry_grace_period);
        if env.ledger().timestamp() <= unlock_at {
            return Err(PolicyError::TooEarly);
        }
        let provider = policy.provider.clone().ok_or(PolicyError::InvalidStatus)?;
        token::Client::new(&env, &policy.terms.market.payout_asset).transfer(
            &env.current_contract_address(),
            &provider,
            &policy.terms.max_payout,
        );
        policy.status = PolicyStatus::Expired;
        policy.settled_at = Some(env.ledger().timestamp());
        write_policy(&env, &policy);
        PolicyExpired {
            provider,
            refunded: policy.terms.max_payout,
        }
        .publish(&env);
        Ok(())
    }

    pub fn cancel_unfunded(env: Env) -> Result<(), PolicyError> {
        let mut policy = read_policy(&env);
        if policy.status != PolicyStatus::AwaitingFunding {
            return Err(PolicyError::InvalidStatus);
        }
        if env.ledger().timestamp() <= policy.terms.funding_deadline {
            return Err(PolicyError::TooEarly);
        }
        policy.terms.borrower.require_auth();
        token::Client::new(&env, &policy.terms.market.payout_asset).transfer(
            &env.current_contract_address(),
            &policy.terms.borrower,
            &policy.terms.premium,
        );
        policy.status = PolicyStatus::Cancelled;
        policy.settled_at = Some(env.ledger().timestamp());
        write_policy(&env, &policy);
        PolicyCancelled {
            borrower: policy.terms.borrower,
            refunded: policy.terms.premium,
        }
        .publish(&env);
        Ok(())
    }
}

fn read_policy(env: &Env) -> Policy {
    env.storage()
        .instance()
        .get(&DataKey::Policy)
        .expect("policy is initialized")
}

fn write_policy(env: &Env, policy: &Policy) {
    env.storage().instance().set(&DataKey::Policy, policy);
    // Thirty days of ledgers outlives the longest policy and its grace period.
    env.storage().instance().extend_ttl(518_400, 535_680);
}

#[cfg(test)]
mod test;
