//! Reads the two things we need from a till's certificate. Strict: fixed order, no searching, no offsets from callers.

/// Start of a P-256 public key inside a certificate, up to the 0x04 that opens the 65-byte key.
const P256: [u8; 23] = [
    0x30, 0x13, 0x06, 0x07, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x02, 0x01, 0x06, 0x08, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x03,
    0x01, 0x07, 0x03, 0x42,
];
/// 1.2.40.0.10.1.11.1, the Austrian finance administration's mark for a till owner's certificate.
const TILL: [u8; 7] = [0x2a, 0x28, 0x00, 0x0a, 0x01, 0x0b, 0x01];
/// sha256WithRSAEncryption
const RSA_SHA256: [u8; 13] = [0x06, 0x09, 0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x0b, 0x05, 0x00];

pub struct Cert<'a> {
    pub signed: &'a [u8],
    pub signature: &'a [u8],
    pub serial: [u8; 20],
    pub key: [u8; 65],
}

/// Takes one element with this tag off the front. Returns its content.
fn take<'a>(b: &mut &'a [u8], tag: u8) -> Option<&'a [u8]> {
    let (head, len) = match (*b.first()?, *b.get(1)?) {
        (t, _) if t != tag => return None,
        (_, l @ 0..=0x7f) => (2, l as usize),
        (_, 0x81) => (3, *b.get(2)? as usize),
        (_, 0x82) => (4, (*b.get(2)? as usize) << 8 | *b.get(3)? as usize),
        _ => return None,
    };
    let body = b.get(head..head + len)?;
    *b = &b[head + len..];
    Some(body)
}

pub fn read(der: &[u8]) -> Option<Cert<'_>> {
    let mut all = der;
    let mut outer = take(&mut all, 0x30)?;
    let start = outer;
    let mut b = take(&mut outer, 0x30)?;
    let signed = &start[..start.len() - outer.len()];
    let algorithm = take(&mut outer, 0x30)?;
    let signature = take(&mut outer, 0x03)?.strip_prefix(&[0])?;
    if !all.is_empty() || !outer.is_empty() || algorithm != RSA_SHA256 {
        return None;
    }
    take(&mut b, 0xa0)?; // version
    let mut digits = take(&mut b, 0x02)?;
    while let [0, rest @ ..] = digits {
        digits = rest;
    }
    let mut serial = [0; 20];
    serial[20usize.checked_sub(digits.len())?..].copy_from_slice(digits);
    for _ in 0..4 {
        take(&mut b, 0x30)?; // algorithm, issuer, validity, subject
    }
    let key = take(&mut b, 0x30)?.strip_prefix(&P256)?.strip_prefix(&[0])?.try_into().ok()?;
    let mut extensions = take(&mut take(&mut b, 0xa3)?, 0x30)?;
    while !extensions.is_empty() {
        if take(&mut take(&mut extensions, 0x30)?, 0x06)? == TILL {
            return Some(Cert { signed, signature, serial, key });
        }
    }
    None
}
