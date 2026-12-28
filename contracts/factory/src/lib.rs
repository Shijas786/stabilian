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
    Market,
    Policy(u64),
}

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum FactoryError {
    AlreadyInitialized = 1,
    InvalidMarket = 2,
    TagInUse = 3,
}

#[contractevent]
pub struct PolicyCreated {
    #[topic]
    pub policy: Address,
    pub index: u64,
}

#[contractevent]
pub struct PolicyCodePublished {
    pub tag: String,
    pub wasm_hash: BytesN<32>,
}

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

    pub fn policy_tag(env: Env) -> String {
        env.storage().instance().get(&DataKey::PolicyTag).unwrap()
    }

    /// Sets the code for vaults created from now on. A tag is written once, so
    /// every existing vault keeps the code it was created with.
    pub fn publish_policy_code(
        env: Env,
        tag: String,
        wasm_hash: BytesN<32>,
    ) -> Result<(), FactoryError> {
        Self::admin(env.clone()).require_auth();
        if env.executable_refs().has(&tag) {
            return Err(FactoryError::TagInUse);
        }
        env.executable_refs().set(&tag, &wasm_hash);
        env.storage().instance().set(&DataKey::PolicyTag, &tag);
        extend(&env);
        PolicyCodePublished { tag, wasm_hash }.publish(&env);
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
        let tag = Self::policy_tag(env.clone());
        env.executable_refs().extend_ttl(&tag, TTL, TTL);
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
