//! Checks the zero-knowledge proof that a sealed receipt satisfies a claim.
use soroban_sdk::{Bytes, Env};
use ultrahonk_soroban_verifier::{Flavour, UltraHonkVerifier};

/// Built from `circuit/`. A caller who could choose the key could choose what the proof means.
const KEY: &[u8] = include_bytes!("../vk");

/// Only the flavour that hides the receipt is accepted.
pub fn holds(e: &Env, public: &Bytes, proof: &Bytes) -> bool {
    UltraHonkVerifier::new(e, Flavour::Zk, &Bytes::from_slice(e, KEY))
        .is_ok_and(|v| v.verify(proof, public).is_ok())
}
