#![no_std]

use soroban_sdk::{contracttype, Address, Symbol};

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Market {
    pub pool: Address,
    pub collateral: Address,
    pub payout_asset: Address,
    pub oracle_guard: Address,
    pub oracle_asset: Symbol,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PolicyTerms {
    pub borrower: Address,
    pub market: Market,
    pub trigger_price: i128,
    pub premium: i128,
    pub max_payout: i128,
    pub funding_deadline: u64,
    pub expires_at: u64,
    pub expiry_grace_period: u64,
}
