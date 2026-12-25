#![no_std]
//! Bonafide pays people back for receipts that an Austrian till sealed, without publishing the receipt.
//! A company locks money for a trip. A traveller proves in zero knowledge that a listed till sealed a receipt for
//! that amount inside the trip, and is paid. The contract never sees the receipt.
#![allow(unused_variables, dead_code)] // until every function is written
use soroban_sdk::{contract, contractimpl, Address, Bytes, BytesN, Env, Vec};

mod cert;
mod rsa;
mod types;
pub use types::*;

#[contract]
pub struct Bonafide;

#[contractimpl]
impl Bonafide {
    pub fn __constructor(e: Env, token: Address, verifier: Address, issuers: Vec<Issuer>) {
        todo!()
    }

    // ---- the till list: anyone may add a till whose certificate an issuer signed; nobody can remove one ----

    /// Returns the till's place in the list.
    pub fn add_till(e: Env, issuer: u32, certificate: Bytes) -> Result<u32, Error> {
        todo!()
    }
    pub fn tills(e: Env) -> u32 {
        todo!()
    }
    pub fn leaf(e: Env, index: u32) -> BytesN<32> {
        todo!()
    }
    pub fn root(e: Env) -> BytesN<32> {
        todo!()
    }

    // ---- pots ----

    pub fn open(e: Env, company: Address, terms: Terms) -> Result<u32, Error> {
        todo!()
    }
    /// What the invite key in a person's link signs to bind that link to their address.
    pub fn invitation(e: Env, pot: u32, who: Address) -> Bytes {
        todo!()
    }
    /// Needs no authorisation from `who`: only the holder of the link can produce the signature.
    pub fn join(e: Env, pot: u32, who: Address, invite: BytesN<32>, signature: BytesN<64>) -> Result<(), Error> {
        todo!()
    }
    /// The number a proof carries so that it fits one contract, one pot and one claimant.
    pub fn who(e: Env, pot: u32, who: Address) -> BytesN<32> {
        todo!()
    }
    /// The purchase times a claim made now may cover, as yyyymmddhhmmss.
    pub fn window(e: Env, pot: u32) -> Result<(u64, u64), Error> {
        todo!()
    }
    /// Returns the claim's number in this pot.
    pub fn claim(e: Env, pot: u32, who: Address, receipt: Receipt, proof: Bytes) -> Result<u32, Error> {
        todo!()
    }
    pub fn approve(e: Env, pot: u32, number: u32) -> Result<(), Error> {
        todo!()
    }
    pub fn refuse(e: Env, pot: u32, number: u32) -> Result<(), Error> {
        todo!()
    }
    /// Anyone may return a claim the company left waiting too long.
    pub fn expire(e: Env, pot: u32, number: u32) -> Result<(), Error> {
        todo!()
    }
    /// Sends the company what is neither paid nor waiting, once the pot has closed.
    pub fn close(e: Env, pot: u32) -> Result<i128, Error> {
        todo!()
    }

    // ---- reading ----

    pub fn pot(e: Env, pot: u32) -> Result<Pot, Error> {
        todo!()
    }
    pub fn claims(e: Env, pot: u32) -> u32 {
        todo!()
    }
    pub fn claimed(e: Env, pot: u32, number: u32) -> Result<Claim, Error> {
        todo!()
    }
    /// What this person may still claim from this pot; nothing if they never joined.
    pub fn share(e: Env, pot: u32, who: Address) -> i128 {
        todo!()
    }
}

#[cfg(test)]
mod test;
