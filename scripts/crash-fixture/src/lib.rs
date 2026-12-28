#![no_std]
//! Test-only inputs for an isolated copy of Blend. No authority over the shared pool.
use soroban_sdk::{contract, contractimpl, contracttype, Address, Env};

#[contracttype]
pub enum Asset {
    Stellar(Address),
}
#[contracttype]
pub struct Price {
    pub price: i128,
    pub timestamp: u64,
}
#[contracttype]
pub struct Backstop {
    pub tokens: i128,
    pub shares: i128,
    pub q4w_pct: i128,
    pub blnd: i128,
    pub usdc: i128,
    pub token_spot_price: i128,
}

#[contract]
pub struct Fixture;

#[contractimpl]
impl Fixture {
    pub fn __constructor(env: Env, admin: Address, xlm: Address) {
        env.storage().instance().set(&0u32, &admin);
        env.storage().instance().set(&1u32, &xlm);
    }

    pub fn crash(env: Env) {
        env.storage()
            .instance()
            .get::<_, Address>(&0u32)
            .unwrap()
            .require_auth();
        env.storage().instance().set(&2u32, &true);
    }

    pub fn decimals() -> u32 {
        7
    }

    pub fn lastprice(env: Env, asset: Asset) -> Option<Price> {
        let Asset::Stellar(address) = asset;
        let price = if address != env.storage().instance().get::<_, Address>(&1u32).unwrap() {
            10_000_000
        } else if env.storage().instance().has(&2u32) {
            3_400_000
        } else {
            4_200_000
        };
        Some(Price {
            price,
            timestamp: env.ledger().timestamp(),
        })
    }

    // Blend requires backstop metadata to activate a new pool. No deposits,
    // emissions, or bad-debt transfers are provided by this fixture.
    pub fn pool_data(_pool: Address) -> Backstop {
        Backstop {
            tokens: 0,
            shares: 0,
            q4w_pct: 0,
            blnd: 1_000_000_000_000,
            usdc: 1_000_000_000_000,
            token_spot_price: 10_000_000,
        }
    }
}
