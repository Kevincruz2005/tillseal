use soroban_sdk::{contracterror, contracttype, Address, BytesN, Vec};

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
pub enum Error {
    NotACertificate = 1,
    NotFromTheIssuer = 2,
    TillAlreadyListed = 3,
    ListFull = 4,
    BadTerms = 5,
    NoSuchPot = 6,
    Closed = 7,
    BadInvite = 8,
    NotJoined = 9,
    NotRecent = 10,
    UnknownList = 11,
    BadNumber = 12,
    AlreadyUsed = 13,
    OverAllowance = 14,
    NotEnoughLeft = 15,
    BadProof = 16,
    NothingWaiting = 17,
    TooLate = 18,
    StillOpen = 19,
}

/// Who certifies tills. `code` is the number printed on receipts as R1-AT<code>. One code may have several keys.
#[contracttype]
#[derive(Clone)]
pub struct Issuer {
    pub code: u32,
    pub modulus: BytesN<512>,
    pub exponent: u32,
}

/// What a company decides when it opens a pot. Amounts are in the token's smallest unit, days are yyyymmdd in Austria.
#[contracttype]
#[derive(Clone)]
pub struct Terms {
    pub first: u32,
    pub last: u32,
    /// More than this waits for the company's yes.
    pub per_receipt: i128,
    pub per_person: i128,
    pub budget: i128,
    /// One ed25519 public key per person. Its secret half travels in that person's link and works once.
    pub invites: Vec<BytesN<32>>,
    /// Other companies whose paid receipts this pot refuses.
    pub also_refuses: Vec<Address>,
    /// The company's Grumpkin public key, x then y. Every claim carries the receipt locked to it.
    pub company_key: BytesN<64>,
}

#[contracttype]
#[derive(Clone)]
pub struct Pot {
    pub company: Address,
    pub terms: Terms,
    /// Money neither paid nor set aside.
    pub left: i128,
    /// No claim is taken from this moment on.
    pub closes: u64,
}

/// What a claim says, besides the proof. `from`, `to` are yyyymmddhhmmss and must equal `window(pot)`.
#[contracttype]
#[derive(Clone)]
pub struct Receipt {
    pub cents: u64,
    pub from: u64,
    pub to: u64,
    /// Root of the till list the proof was made against.
    pub root: BytesN<32>,
    /// One-time code of this receipt.
    pub used: BytesN<32>,
    pub sender: BytesN<64>,
    pub copy: BytesN<256>,
}

#[contracttype]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum State {
    Paid = 0,
    Waiting = 1,
    Returned = 2,
}

#[contracttype]
#[derive(Clone)]
pub struct Claim {
    pub who: Address,
    pub amount: i128,
    pub state: State,
    /// A waiting claim returns to the pot from this moment on.
    pub until: u64,
    pub used: BytesN<32>,
    pub sender: BytesN<64>,
    pub copy: BytesN<256>,
}
