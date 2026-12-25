//! RSA-4096 signature check (PKCS #1 v1.5, SHA-256). Stellar has no host function for RSA, so this is plain arithmetic.
pub const BYTES: usize = 512;
const N: usize = BYTES / 4;
type Num = [u32; N]; // least significant limb first

/// DER prefix of a SHA-256 digest, as PKCS #1 v1.5 requires.
const SHA256: [u8; 19] = [
    0x30, 0x31, 0x30, 0x0d, 0x06, 0x09, 0x60, 0x86, 0x48, 0x01, 0x65, 0x03, 0x04, 0x02, 0x01, 0x05, 0x00, 0x04, 0x20,
];

fn num(b: &[u8; BYTES]) -> Num {
    core::array::from_fn(|i| u32::from_be_bytes(core::array::from_fn(|j| b[BYTES - 4 * (i + 1) + j])))
}

fn bytes(a: &Num) -> [u8; BYTES] {
    core::array::from_fn(|i| a[(BYTES - 1 - i) / 4].to_be_bytes()[i % 4])
}

fn less(a: &Num, b: &Num) -> bool {
    a.iter().rev().lt(b.iter().rev())
}

fn sub(a: &mut Num, b: &Num) {
    let mut borrow = 0;
    for i in 0..N {
        let d = (a[i] as u64).wrapping_sub(b[i] as u64 + borrow);
        a[i] = d as u32;
        borrow = d >> 63;
    }
}

/// a * b / 2^4096 mod n (Montgomery), for a, b < n.
fn mul(a: &Num, b: &Num, n: &Num, inv: u32) -> Num {
    let (mut t, mut top) = ([0u32; N], 0u64);
    for x in a {
        let mut lo = t[0] as u64 + *x as u64 * b[0] as u64;
        let m = (lo as u32).wrapping_mul(inv);
        let mut hi = (lo as u32) as u64 + m as u64 * n[0] as u64;
        (lo, hi) = (lo >> 32, hi >> 32);
        for j in 1..N {
            lo += t[j] as u64 + *x as u64 * b[j] as u64;
            hi += (lo as u32) as u64 + m as u64 * n[j] as u64;
            t[j - 1] = hi as u32;
            (lo, hi) = (lo >> 32, hi >> 32);
        }
        top += lo + hi;
        t[N - 1] = top as u32;
        top >>= 32;
    }
    if top != 0 || !less(&t, n) {
        sub(&mut t, n);
    }
    t
}

/// True only if `sig` is the signature of `digest` under modulus `n` and exponent `e`. The whole padding is compared:
/// with exponent 3, checking less than that lets anyone forge.
pub fn verify(n: &[u8; BYTES], e: u32, sig: &[u8; BYTES], digest: &[u8; 32]) -> bool {
    let (n, s) = (num(n), num(sig));
    if n[N - 1] >> 31 == 0 || n[0] & 1 == 0 || e < 3 || e & 1 == 0 || !less(&s, &n) {
        return false;
    }
    let mut inv = 1u32; // -1/n mod 2^32
    for _ in 0..5 {
        inv = inv.wrapping_mul(2u32.wrapping_sub(n[0].wrapping_mul(inv)));
    }
    inv = inv.wrapping_neg();
    // 2^8192 mod n: start from 2^4096 - n, double 128 times, then square five times.
    let mut r2 = [0u32; N];
    sub(&mut r2, &n);
    for _ in 0..128 {
        let carry = r2[N - 1] >> 31;
        for i in (1..N).rev() {
            r2[i] = r2[i] << 1 | r2[i - 1] >> 31;
        }
        r2[0] <<= 1;
        if carry != 0 || !less(&r2, &n) {
            sub(&mut r2, &n);
        }
    }
    for _ in 0..5 {
        r2 = mul(&r2, &r2, &n, inv);
    }
    let base = mul(&s, &r2, &n, inv);
    let mut x = base;
    for i in (1..31 - e.leading_zeros()).rev() {
        x = mul(&x, &x, &n, inv);
        if e >> i & 1 == 1 {
            x = mul(&x, &base, &n, inv);
        }
    }
    x = mul(&x, &x, &n, inv);
    let got = bytes(&mul(&x, &s, &n, inv)); // e is odd: the last factor also leaves Montgomery form
    let mut want = [0xffu8; BYTES];
    want[0] = 0;
    want[1] = 1;
    want[BYTES - 52] = 0;
    want[BYTES - 51..BYTES - 32].copy_from_slice(&SHA256);
    want[BYTES - 32..].copy_from_slice(digest);
    got == want
}
