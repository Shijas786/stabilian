#![no_std]

use shield_types::{Market, PolicyTerms};
use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype, Address, BytesN,
    ContractExecutable, ContractExecutableRef, Env, String,
};

#[contracttype]
enum DataKey {
    Admin,
    PolicyTag,
    PolicyCount,
    Pending,
    Market,
    Policy(u64),
}

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum FactoryError {
    AlreadyInitialized = 1,
    InvalidMarket = 2,
    NothingPending = 3,
    TooEarly = 4,
}

#[contractevent]
pub struct PolicyCreated {
    #[topic]
    pub policy: Address,
    pub index: u64,
}

#[contractevent]
pub struct PolicyCodeProposed {
    pub wasm_hash: BytesN<32>,
    pub effective_at: u64,
}

#[contractevent]
pub struct PolicyCodeWithdrawn {
    pub wasm_hash: BytesN<32>,
}

#[contractevent]
pub struct PolicyCodePublished {
    pub wasm_hash: BytesN<32>,
}

// Policies last at most 24 days plus one day of grace.
const UPGRADE_DELAY: u64 = 30 * 86_400;
// About 120 days of ledgers, renewed whenever the factory is used.
const TTL: u32 = 2_073_600;

fn extend(env: &Env) {
    env.storage().instance().extend_ttl(TTL - 17_280, TTL);
}

#[contract]
pub struct PolicyFactoryContract;

#[contractimpl]
impl PolicyFactoryContract {
    pub fn __constructor(
        env: Env,
        admin: Address,
        policy_tag: String,
        policy_wasm_hash: BytesN<32>,
        market: Market,
    ) -> Result<(), FactoryError> {
        if env.storage().instance().has(&DataKey::Admin) {
            return Err(FactoryError::AlreadyInitialized);
        }
        env.storage().instance().set(&DataKey::Admin, &admin);
        env.storage().instance().set(&DataKey::Market, &market);
        env.storage()
            .instance()
            .set(&DataKey::PolicyTag, &policy_tag);
        env.storage().instance().set(&DataKey::PolicyCount, &0_u64);
        env.executable_refs().set(&policy_tag, &policy_wasm_hash);
        Ok(())
    }

    pub fn admin(env: Env) -> Address {
        env.storage().instance().get(&DataKey::Admin).unwrap()
    }

    pub fn market(env: Env) -> Market {
        env.storage().instance().get(&DataKey::Market).unwrap()
    }

    pub fn policy_at(env: Env, index: u64) -> Option<Address> {
        env.storage().persistent().get(&DataKey::Policy(index))
    }

    pub fn policy_count(env: Env) -> u64 {
        env.storage()
            .instance()
            .get(&DataKey::PolicyCount)
            .unwrap_or(0)
    }

    pub fn pending_policy_code(env: Env) -> Option<(BytesN<32>, u64)> {
        env.storage().instance().get(&DataKey::Pending)
    }

    /// Announces new vault code. It cannot take effect until every vault that
    /// exists today has passed its expiry and grace period.
    pub fn propose_policy_code(env: Env, wasm_hash: BytesN<32>) {
        Self::admin(env.clone()).require_auth();
        let effective_at = env.ledger().timestamp() + UPGRADE_DELAY;
        env.storage()
            .instance()
            .set(&DataKey::Pending, &(wasm_hash.clone(), effective_at));
        extend(&env);
        PolicyCodeProposed {
            wasm_hash,
            effective_at,
        }
        .publish(&env);
    }

    pub fn withdraw_policy_code(env: Env) -> Result<(), FactoryError> {
        Self::admin(env.clone()).require_auth();
        let (wasm_hash, _) =
            Self::pending_policy_code(env.clone()).ok_or(FactoryError::NothingPending)?;
        env.storage().instance().remove(&DataKey::Pending);
        PolicyCodeWithdrawn { wasm_hash }.publish(&env);
        Ok(())
    }

    /// Anyone can apply a proposal once its delay has passed.
    pub fn publish_policy_code(env: Env) -> Result<(), FactoryError> {
        let (wasm_hash, effective_at) =
            Self::pending_policy_code(env.clone()).ok_or(FactoryError::NothingPending)?;
        if env.ledger().timestamp() < effective_at {
            return Err(FactoryError::TooEarly);
        }
        let tag: String = env.storage().instance().get(&DataKey::PolicyTag).unwrap();
        env.executable_refs().set(&tag, &wasm_hash);
        env.storage().instance().remove(&DataKey::Pending);
        PolicyCodePublished { wasm_hash }.publish(&env);
        Ok(())
    }

    pub fn create_policy(
        env: Env,
        salt: BytesN<32>,
        terms: PolicyTerms,
    ) -> Result<Address, FactoryError> {
        terms.borrower.require_auth();
        if terms.market != Self::market(env.clone()) {
            return Err(FactoryError::InvalidMarket);
        }
        let tag: String = env.storage().instance().get(&DataKey::PolicyTag).unwrap();
        let policy = env.deployer().with_current_contract(salt).deploy_contract(
            ContractExecutable::ExternalRef(ContractExecutableRef {
                owner: env.current_contract_address(),
                tag,
            }),
            (terms,),
        );
        let index = Self::policy_count(env.clone()).saturating_add(1);
        env.storage().instance().set(&DataKey::PolicyCount, &index);
        let key = DataKey::Policy(index);
        env.storage().persistent().set(&key, &policy);
        env.storage().persistent().extend_ttl(&key, TTL, TTL);
        extend(&env);
        PolicyCreated {
            policy: policy.clone(),
            index,
        }
        .publish(&env);
        Ok(policy)
    }
}

#[cfg(test)]
mod test;
