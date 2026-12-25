#![no_std]
//! Bonafide pays people back for receipts that an Austrian till sealed, without publishing the receipt.
use soroban_sdk::{contract, contractimpl, Bytes, Env};

mod proof;

#[contract]
pub struct Bonafide;

#[contractimpl]
impl Bonafide {
    pub fn check_proof(e: Env, public: Bytes, proof: Bytes) -> bool {
        proof::holds(&e, &public, &proof)
    }
}

#[cfg(test)]
mod test;
