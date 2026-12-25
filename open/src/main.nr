// The tax adviser's side, only ever run on its own device: never proved, never sent anywhere.
// Gives the public key for `secret`, and unlocks a claim's copy that was locked to it.
use std::embedded_curve_ops::{EmbeddedCurvePoint, EmbeddedCurveScalar, fixed_base_scalar_mul, multi_scalar_mul};
use std::hash::poseidon2_permutation;

fn hash2(a: Field, b: Field) -> Field {
    poseidon2_permutation([a, b, 0, 0x20000000000000000])[0]
}

fn main(secret: Field, sender: [Field; 2], copy: [Field; 7]) -> pub ([Field; 2], [Field; 7]) {
    let s = EmbeddedCurveScalar::from_field(secret);
    let adviser = fixed_base_scalar_mul(s);
    let shared = multi_scalar_mul([EmbeddedCurvePoint { x: sender[0], y: sender[1] }], [s]);
    let key = hash2(shared.x, shared.y);
    let mut plain = copy;
    for i in 0..7 {
        plain[i] -= hash2(key, i as Field);
    }
    ([adviser.x, adviser.y], plain)
}
