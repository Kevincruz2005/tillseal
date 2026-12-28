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
    AlreadyJoined = 9,
    NotRecent = 10,
    UnknownList = 11,
    BadNumber = 12,
    AlreadyUsed = 13,
    AlreadyToday = 14,
    NotEnoughLeft = 15,
    BadProof = 16,
    CardSpent = 17,
    UnknownCard = 18,
    StillOpen = 19,
    DayOff = 20,
    BadKind = 21,
    BadAmount = 22,
}

/// Who certifies tills. `code` is the number printed on receipts as R1-AT<code>. One code may have several keys.
#[contracttype]
#[derive(Clone)]
pub struct Issuer {
    pub code: u32,
    pub modulus: BytesN<512>,
    pub exponent: u32,
}

/// What a company decides when it opens a pot. Days are yyyymmdd in Austria, the two limits are cents.
#[contracttype]
#[derive(Clone)]
pub struct Terms {
    /// First and last day of lunches, in one calendar year.
    pub first: u32,
    pub last: u32,
    /// The most one lunch pays: at a restaurant at most 800, at a grocery shop at most 200.
    pub meal: u64,
    pub grocery: u64,
    /// In the token's smallest unit.
    pub budget: i128,
    /// The ed25519 public key that signs each person's link. Links can be made at any time, so people can be added while
    /// the pot runs, and the pot stays the same size however many there are.
    pub inviter: BytesN<32>,
    /// The days of the week with lunch money: bit 0 is Monday, bit 6 is Sunday.
    pub weekdays: u32,
    /// Further days without it, such as holidays.
    pub days_off: Vec<u32>,
    /// Other companies whose paid receipts this pot refuses.
    pub also_refuses: Vec<Address>,
    /// The tax adviser's Grumpkin public key, x then y. Every claim carries the receipt and the card's owner locked to it.
    pub adviser_key: BytesN<64>,
}

#[contracttype]
#[derive(Clone)]
pub struct Pot {
    pub company: Address,
    pub terms: Terms,
    /// Money not yet on a card. The company gets it back after closing.
    pub left: i128,
    /// Money on cards, not yet cashed out. It is the workers'.
    pub owed: i128,
    /// No lunch is taken from this moment on.
    pub closes: u64,
    /// How many people have joined.
    pub joined: u32,
}

/// What a lunch claim says, besides the proof.
#[contracttype]
#[derive(Clone)]
pub struct Lunch {
    pub cents: u64,
    /// The day on the receipt.
    pub day: u32,
    /// Root of the till list the proof was made against.
    pub till_root: BytesN<32>,
    /// One-time code of this receipt.
    pub used: BytesN<32>,
    pub sender: BytesN<64>,
    pub copy: BytesN<224>,
    /// Root of the card list the proof was made against, the old card's one-time code, the new card, and the day's
    /// one-time code.
    pub card_root: BytesN<32>,
    pub spent: BytesN<32>,
    pub card: BytesN<32>,
    pub day_code: BytesN<32>,
}

/// What a cash-out or a year's report says, besides the proof. `owner` and `total` are zero unless reporting.
#[contracttype]
#[derive(Clone)]
pub struct Change {
    pub cents: u64,
    pub card_root: BytesN<32>,
    pub spent: BytesN<32>,
    pub card: BytesN<32>,
    pub owner: BytesN<32>,
    pub total: u64,
}

/// A year's total as a card's owner told it, and the ledger time when they did. Only one told after the pot closed is
/// sure to be final.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Told {
    pub total: u64,
    pub at: u64,
}

/// What stays of a lunch for the tax adviser.
#[contracttype]
#[derive(Clone)]
pub struct Claim {
    pub day: u32,
    pub amount: i128,
    pub used: BytesN<32>,
    pub sender: BytesN<64>,
    pub copy: BytesN<224>,
}
