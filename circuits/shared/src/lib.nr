//! What both proofs must hash in exactly the same way, as `contracts/tillseal` does too.
use std::hash::poseidon2_permutation;

pub global DEPTH: u32 = 20;

/// The same two-input sponge as Stellar's poseidon2_hash, so the contract can build the trees.
pub fn hash2(a: Field, b: Field) -> Field {
    poseidon2_permutation([a, b, 0, 0x20000000000000000])[0]
}

/// The root of a tree, from one leaf and its siblings.
pub fn climb(leaf: Field, path: [Field; DEPTH], right: [bool; DEPTH]) -> Field {
    let mut node = leaf;
    for i in 0..DEPTH {
        let (a, b) = if right[i] { (path[i], node) } else { (node, path[i]) };
        node = hash2(a, b);
    }
    node
}

/// From a worker's secret: who owns the card (shown once, when joining), the name behind its one-time codes, and the
/// seed of its blinding numbers. The secret never leaves the worker's device.
pub fn keys(worker: Field) -> (Field, Field, Field) {
    (hash2(worker, 1), hash2(worker, 2), hash2(worker, 3))
}

/// A lunch card: what it has taken this year and what is on it now, readable by nobody but its owner.
pub fn card(owner: Field, total: u64, balance: u64, salt: Field) -> Field {
    hash2(owner, hash2(hash2(total as Field, balance as Field), salt))
}
