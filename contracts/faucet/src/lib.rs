#![no_std]
//! Hands out test money. It is the admin of the TEUR asset contract, and minting is all it can do with that.
use soroban_sdk::{contract, contractimpl, symbol_short, token, Address, Env, Symbol};

const TOKEN: Symbol = symbol_short!("token");

#[contract]
pub struct Faucet;

#[contractimpl]
impl Faucet {
    pub fn __constructor(e: Env, token: Address) {
        e.storage().instance().set(&TOKEN, &token);
    }

    /// Anyone may call this: the money is worth nothing.
    pub fn drip(e: Env, to: Address) {
        let token: Address = e.storage().instance().get(&TOKEN).unwrap();
        let one = 10i128.pow(token::Client::new(&e, &token).decimals());
        token::StellarAssetClient::new(&e, &token).mint(&to, &(1000 * one));
    }
}

#[cfg(test)]
mod test;
