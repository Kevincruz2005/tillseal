// Proves: "I hold a receipt sealed by a listed Austrian till, for this total, inside these dates."
// Public: the total, the dates, the claimer, the till list's root, a one-time code and the receipt locked for the company.
use std::embedded_curve_ops::{EmbeddedCurvePoint, EmbeddedCurveScalar, fixed_base_scalar_mul, multi_scalar_mul};
use std::hash::{poseidon2_permutation, sha256_compression};

global BODY: u32 = 168; // longest receipt text (without its signature) that fits four SHA-256 blocks
global CHARS: u32 = 224; // the same text in base64url
global MSG: u32 = 256;
global DEPTH: u32 = 20; // room for about a million tills
global COPY: u32 = 8; // the receipt text and its signature, 31 bytes a field
global HEAD: [u8; 21] = "eyJhbGciOiJFUzI1NiJ9.".as_bytes();
global URL: [u8; 64] = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_".as_bytes();
global IV: [u32; 8] = [
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
];

/// The same two-input sponge as Stellar's poseidon2_hash, so the contract can build the tree.
fn hash2(a: Field, b: Field) -> Field {
    poseidon2_permutation([a, b, 0, 0x20000000000000000])[0]
}

/// Encrypts the receipt so that only the company's secret opens it.
fn lock(body: [u8; BODY], signature: [u8; 64], company: [Field; 2], secret: Field) -> ([Field; 2], [Field; COPY]) {
    assert(secret != 0);
    let s = EmbeddedCurveScalar::from_field(secret);
    let shared = multi_scalar_mul([EmbeddedCurvePoint { x: company[0], y: company[1] }], [s]);
    let key = hash2(shared.x, shared.y);
    let mut copy = [0; COPY];
    for i in 0..COPY {
        let mut v = 0;
        for k in 0..31 {
            let at = 31 * i + k;
            let byte = if at < BODY { body[at] } else if at < BODY + 64 { signature[at - BODY] } else { 0 };
            v = v * 256 + byte as Field;
        }
        copy[i] = v + hash2(key, i as Field);
    }
    let r = fixed_base_scalar_mul(s);
    ([r.x, r.y], copy)
}

/// The till signs base64url(header) "." base64url(text), hashed with SHA-256.
fn digest(body: [u8; BODY], len: u32) -> [u8; 32] {
    let mut msg = [0 as u8; MSG];
    for i in 0..21 {
        msg[i] = HEAD[i];
    }
    let n = (len * 4 + 2) / 3;
    for g in 0..BODY / 3 {
        let v = (body[3 * g] as u32) * 65536 + (body[3 * g + 1] as u32) * 256 + (body[3 * g + 2] as u32);
        let six = [v / 262144, (v / 4096) % 64, (v / 64) % 64, v % 64];
        for k in 0..4 {
            let i = 4 * g + k;
            msg[21 + i] = if i < n { URL[six[k]] } else if i == n { 0x80 } else { 0 };
        }
    }
    if n == CHARS {
        msg[21 + CHARS] = 0x80;
    }
    let blocks = (21 + n + 9 + 63) / 64;
    let (mut state, mut out) = (IV, IV);
    for b in 0..MSG / 64 {
        let mut w = [0 as u32; 16];
        for i in 0..16 {
            let at = 64 * b + 4 * i;
            w[i] = (msg[at] as u32) * 16777216 + (msg[at + 1] as u32) * 65536 + (msg[at + 2] as u32) * 256 + (msg[at + 3] as u32);
        }
        if b + 1 == blocks {
            w[15] = (21 + n) * 8;
        }
        state = sha256_compression(w, state);
        if b + 1 == blocks {
            out = state;
        }
    }
    let mut bytes = [0 as u8; 32];
    for i in 0..8 {
        let b: [u8; 4] = (out[i] as Field).to_be_bytes();
        for k in 0..4 {
            bytes[4 * i + k] = b[k];
        }
    }
    bytes
}

fn digit(c: u8) -> Field {
    assert((c >= 48) & (c <= 57), "not a digit");
    (c - 48) as Field
}

struct Read {
    issuer: Field,
    time: u64,
    cents: u64,
    serial: Field,
}

/// _R1-AT<issuer>_<till>_<number>_<time>_<five amounts>_<turnover>_<serial>_<chain>
fn read(body: [u8; BODY], len: u32, time_at: u32, turnover_at: u32) -> Read {
    let start = "_R1-AT".as_bytes();
    for i in 0..6 {
        assert(body[i] == start[i], "not a receipt");
    }
    let (mut bars, mut issuer, mut serial) = (1 as u32, 0, 0);
    let (mut cur, mut minus, mut decimals, mut total) = (0, false, 0 as u32, 0);
    let (mut time_ok, mut turnover_ok) = (false, false);
    for i in 6..BODY {
        let c = body[i];
        if i >= len {
            assert(c == 0, "text after the end");
        } else if c == 95 {
            if (bars >= 5) & (bars <= 9) {
                assert(decimals == 3, "bad amount");
                total += if minus { 0 - cur } else { cur };
            }
            bars += 1;
            cur = 0;
            minus = false;
            decimals = 0;
            time_ok = time_ok | ((bars == 4) & (i == time_at));
            turnover_ok = turnover_ok | ((bars == 10) & (i == turnover_at));
        } else if bars == 1 {
            issuer = issuer * 10 + digit(c);
        } else if (bars >= 5) & (bars <= 9) {
            if c == 45 {
                assert(body[i - 1] == 95, "bad sign");
                minus = true;
            } else if c == 44 {
                assert(decimals == 0, "bad amount");
                decimals = 1;
            } else {
                cur = cur * 10 + digit(c);
                decimals += if decimals > 0 { 1 } else { 0 };
            }
        } else if bars == 11 {
            let low = if c >= 97 { c - 32 } else { c };
            serial = serial * 16 + if low >= 65 {
                assert(low <= 70, "not hex");
                (low - 55) as Field
            } else {
                digit(low)
            };
        }
    }
    assert(bars == 12, "wrong number of fields");
    assert(time_ok & turnover_ok, "wrong positions");

    let mut time = 0;
    for k in 0..19 {
        let c = body[time_at + 1 + k];
        if (k == 4) | (k == 7) {
            assert(c == 45, "bad time");
        } else if k == 10 {
            assert(c == 84, "bad time");
        } else if (k == 13) | (k == 16) {
            assert(c == 58, "bad time");
        } else {
            time = time * 10 + digit(c);
        }
    }
    assert(body[time_at + 20] == 95, "bad time");
    // "STO" and "TRA" in base64: a cancelled or a training receipt.
    let mut mark = 0;
    for k in 0..5 {
        mark = mark * 256 + body[turnover_at + 1 + k] as Field;
    }
    assert((mark != 0x553152505f) & (mark != 0x56464a425f), "nothing was paid");
    total.assert_max_bit_size::<40>(); // also refuses totals below zero
    assert(total != 0, "nothing was paid");
    Read { issuer, time: time as u64, cents: total as u64, serial }
}

fn half(b: [u8; 32], from: u32) -> Field {
    let mut v = 0;
    for i in 0..16 {
        v = v * 256 + b[from + i] as Field;
    }
    v
}

/// Returns (root of the till list, one-time code, the sender's half of the key, the locked receipt).
fn main(
    cents: pub u64,
    from: pub u64,
    to: pub u64,
    who: pub Field,
    company: pub [Field; 2],
    body: [u8; BODY],
    len: u32,
    time_at: u32,
    turnover_at: u32,
    signature: [u8; 64],
    key_x: [u8; 32],
    key_y: [u8; 32],
    path: [Field; DEPTH],
    right: [bool; DEPTH],
    secret: Field,
) -> pub (Field, Field, [Field; 2], [Field; COPY]) {
    assert(len <= BODY);
    let r = read(body, len, time_at, turnover_at);
    assert(r.cents == cents, "another total");
    assert((r.time >= from) & (r.time <= to), "outside the dates");
    assert(who != 0);

    let d = digest(body, len);
    assert(std::ecdsa_secp256r1::verify_signature(key_x, key_y, signature, d), "no real seal");

    let key = hash2(hash2(half(key_x, 0), half(key_x, 16)), hash2(half(key_y, 0), half(key_y, 16)));
    let mut root = hash2(key, hash2(r.serial, r.issuer));
    for i in 0..DEPTH {
        let (a, b) = if right[i] { (path[i], root) } else { (root, path[i]) };
        root = hash2(a, b);
    }
    // The whole signed text goes in, so knowing the shop and the receipt number is not enough to find it.
    let (sender, copy) = lock(body, signature, company, secret);
    (root, hash2(half(d, 0), half(d, 16)), sender, copy)
}
