//! The till list and each pot's card list as Merkle trees, hashed exactly as the circuits do it.
use soroban_poseidon::Poseidon2Sponge;
use soroban_sdk::{contracttype, crypto::BnScalar, vec, Env, Vec, U256};

/// Room for about a million leaves.
pub const DEPTH: u32 = 20;

/// Building the sponge loads every round constant, so it is built once and reused.
pub struct Hasher {
    e: Env,
    sponge: Poseidon2Sponge<4, BnScalar>,
}

impl Hasher {
    pub fn new(e: &Env) -> Self {
        Hasher { e: e.clone(), sponge: Poseidon2Sponge::new(e) }
    }

    pub fn pair(&mut self, a: &U256, b: &U256) -> U256 {
        self.sponge.compute_hash(&vec![&self.e, a.clone(), b.clone()])
    }

    /// A till: its public key (0x04, x, y), its certificate's serial number, the issuer's code and what it sells
    /// (1 meals, 2 groceries).
    pub fn leaf(&mut self, key: &[u8; 65], serial: &[u8; 20], issuer: u32, kind: u32) -> U256 {
        let half = |from: usize| U256::from_u128(&self.e, u128::from_be_bytes(core::array::from_fn(|i| key[from + i])));
        let (x_hi, x_lo, y_hi, y_lo) = (half(1), half(17), half(33), half(49));
        let mut wide = [0; 32];
        wide[12..].copy_from_slice(serial);
        let serial = U256::from_be_bytes(&self.e, &soroban_sdk::Bytes::from_array(&self.e, &wide));
        let issuer = U256::from_u128(&self.e, issuer as u128 + ((kind as u128) << 32));
        let (x, y) = (self.pair(&x_hi, &x_lo), self.pair(&y_hi, &y_lo));
        let (key, name) = (self.pair(&x, &y), self.pair(&serial, &issuer));
        self.pair(&key, &name)
    }
}

/// The list so far. `left[i]` is the newest left-hand node at level i: all that adding the next leaf needs.
#[contracttype]
pub struct Tree {
    pub count: u32,
    pub root: U256,
    pub left: Vec<U256>,
}

impl Tree {
    pub fn new(e: &Env) -> Self {
        let zero = U256::from_u32(e, 0);
        let mut left = vec![e];
        for _ in 0..DEPTH {
            left.push_back(zero.clone());
        }
        Tree { count: 0, root: zero, left }
    }

    /// The caller checks that there is room.
    pub fn push(&mut self, hasher: &mut Hasher, leaf: U256) {
        let zero = U256::from_u32(&hasher.e, 0);
        let mut node = leaf;
        for level in 0..DEPTH {
            node = if self.count >> level & 1 == 0 {
                self.left.set(level, node.clone());
                hasher.pair(&node, &zero) // a missing sibling is 0 at every level
            } else {
                hasher.pair(&self.left.get_unchecked(level), &node)
            };
        }
        self.root = node;
        self.count += 1;
    }
}
