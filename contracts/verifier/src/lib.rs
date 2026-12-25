#![no_std]
//! Checks one kind of zero-knowledge proof. It holds no money, and no state but its key.
use soroban_sdk::{contract, contractimpl, symbol_short, Bytes, Env};
use ultrahonk_soroban_verifier::{Flavour, UltraHonkVerifier};

#[contract]
pub struct Verifier;

#[contractimpl]
impl Verifier {
    /// The key says which circuit this copy checks (`web/artifacts/*.vk`). It is set once, here, and nothing changes
    /// it: whoever could choose the key could choose what a proof means.
    pub fn __constructor(e: Env, key: Bytes) {
        assert!(UltraHonkVerifier::new(&e, Flavour::Zk, &key).is_ok(), "not a verification key");
        e.storage().instance().set(&symbol_short!("key"), &key);
    }

    /// Only the flavour that hides the private inputs is accepted.
    pub fn verify(e: Env, public: Bytes, proof: Bytes) -> bool {
        let key: Bytes = e.storage().instance().get(&symbol_short!("key")).unwrap();
        UltraHonkVerifier::new(&e, Flavour::Zk, &key).is_ok_and(|v| v.verify(&proof, &public).is_ok())
    }
}

#[cfg(test)]
mod test;
