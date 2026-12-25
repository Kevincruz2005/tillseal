#![no_std]
//! Checks the zero-knowledge proof that a sealed receipt satisfies a claim. It holds no money and no state.
use soroban_sdk::{contract, contractimpl, Bytes, Env};
use ultrahonk_soroban_verifier::{Flavour, UltraHonkVerifier};

/// Built from `circuit/` by `scripts/circuit.sh`. A caller who could choose the key could choose what a proof means,
/// so it is part of the code.
const KEY: &[u8] = include_bytes!("../vk");

#[contract]
pub struct Verifier;

#[contractimpl]
impl Verifier {
    /// Only the flavour that hides the receipt is accepted.
    pub fn verify(e: Env, public: Bytes, proof: Bytes) -> bool {
        UltraHonkVerifier::new(&e, Flavour::Zk, &Bytes::from_slice(&e, KEY))
            .is_ok_and(|v| v.verify(&proof, &public).is_ok())
    }
}

#[cfg(test)]
mod test;
