#![no_std]
//! Bonafide pays people back for receipts that an Austrian till sealed, without publishing the receipt.
//! A company locks money for a trip. A traveller proves in zero knowledge that a listed till sealed a receipt for
//! that amount inside the trip, and is paid. The contract never sees the receipt.
use soroban_sdk::{
    contract, contractclient, contractevent, contractimpl, contracttype, crypto::bn254::Bn254Fr, token, xdr::ToXdr,
    Address, Bytes, BytesN, Env, Vec, U256,
};

mod cert;
mod date;
mod rsa;
mod tree;
mod types;
pub use types::*;

/// The order of BN254's scalar field. The proof reads numbers modulo this, so larger ones are second names.
const MODULUS: [u8; 32] = [
    0x30, 0x64, 0x4e, 0x72, 0xe1, 0x31, 0xa0, 0x29, 0xb8, 0x50, 0x45, 0xb6, 0x81, 0x81, 0x58, 0x5d, 0x28, 0x33, 0xe8,
    0x48, 0x79, 0xb9, 0x70, 0x91, 0x43, 0xe1, 0xf5, 0x93, 0xf0, 0x00, 0x00, 0x01,
];
const LONGEST_TRIP: i64 = 60;
/// A mistyped year must not lock the money away for good.
const FURTHEST_END: i64 = 365;
const MOST_INVITES: u32 = 20;
const MOST_REFUSED: u32 = 10;
/// How long a company has to say yes or no.
const WAIT: u64 = 7 * 86_400;

#[contracttype]
enum Key {
    Token,
    Verifier,
    Issuers,
    Tree,
    Leaf(u32),
    Listed(BytesN<32>),
    Root(BytesN<32>),
    Pots,
    Pot(u32),
    /// Set once this pot's invite has been used.
    Invite(u32, BytesN<32>),
    Share(u32, Address),
    Claims(u32),
    Claim(u32, u32),
    /// Set while this company has paid, or set money aside for, this receipt.
    Used(Address, BytesN<32>),
}

#[contractevent]
pub struct TillAdded {
    #[topic]
    pub index: u32,
    pub leaf: BytesN<32>,
    pub root: BytesN<32>,
}

#[contractevent]
pub struct Claimed {
    #[topic]
    pub pot: u32,
    #[topic]
    pub who: Address,
    pub number: u32,
    pub amount: i128,
    pub state: State,
}

/// `contracts/verifier`, as far as this contract knows it.
#[contractclient(name = "VerifierClient")]
pub trait Verify {
    fn verify(e: Env, public: Bytes, proof: Bytes) -> bool;
}

/// The serial number and key of a till certificate that carries this issuer's signature.
fn certified(e: &Env, issuer: u32, der: &Bytes) -> Result<([u8; 20], [u8; 65]), Error> {
    let issuers: Vec<Issuer> = e.storage().persistent().get(&Key::Issuers).unwrap();
    let mut buf = [0u8; 2048];
    let slice = buf.get_mut(..der.len() as usize).ok_or(Error::NotACertificate)?;
    der.copy_into_slice(slice);
    let c = cert::read(slice).ok_or(Error::NotACertificate)?;
    let digest = e.crypto().sha256(&Bytes::from_slice(e, c.signed)).to_array();
    let signature = c.signature.try_into().map_err(|_| Error::NotACertificate)?;
    let signed = |i: Issuer| i.code == issuer && rsa::verify(&i.modulus.to_array(), i.exponent, signature, &digest);
    issuers.iter().any(signed).then_some((c.serial, c.key)).ok_or(Error::NotFromTheIssuer)
}

/// A field element as 32 bytes, big-endian.
fn word(number: &U256) -> BytesN<32> {
    number.to_be_bytes().try_into().unwrap()
}

fn token(e: &Env) -> token::Client<'_> {
    token::Client::new(e, &e.storage().instance().get(&Key::Token).unwrap())
}

fn pay(e: &Env, to: &Address, amount: i128) {
    token(e).transfer(&e.current_contract_address(), to, &amount);
}

fn load(e: &Env, pot: u32) -> Result<Pot, Error> {
    e.storage().persistent().get(&Key::Pot(pot)).ok_or(Error::NoSuchPot)
}

/// True if every 32-byte number in here is below the field modulus.
fn canonical<const N: usize>(numbers: &BytesN<N>) -> bool {
    numbers.to_array().chunks(32).all(|n| n < &MODULUS[..])
}

/// True if x then y is a point of Grumpkin, the curve the copy is locked with: y² = x³ − 17. Any other key, such as all
/// zeros, would let anyone open the copy.
fn on_curve(e: &Env, key: &BytesN<64>) -> bool {
    let key = key.to_array();
    let number = |half: &[u8]| Bn254Fr::from_u256(U256::from_be_bytes(e, &Bytes::from_slice(e, half)));
    let (x, y) = (number(&key[..32]), number(&key[32..]));
    y.clone() * y == x.clone() * x.clone() * x - Bn254Fr::from_u256(U256::from_u32(e, 17))
}

/// BadTerms unless the pot makes sense. Returns the last day of the trip.
fn check(e: &Env, t: &Terms) -> Result<i64, Error> {
    let (first, last) = date::day(t.first).zip(date::day(t.last)).ok_or(Error::BadTerms)?;
    let today = date::today(e.ledger().timestamp());
    let distinct = (0..t.invites.len()).all(|i| t.invites.first_index_of(t.invites.get_unchecked(i)) == Some(i));
    let good = first <= last
        && last >= today
        && last - first <= LONGEST_TRIP
        && last <= today + FURTHEST_END
        && 0 < t.per_receipt
        && t.per_receipt <= t.per_person
        && t.budget > 0
        && (1..=MOST_INVITES).contains(&t.invites.len())
        && distinct
        && t.also_refuses.len() <= MOST_REFUSED
        && canonical(&t.company_key)
        && on_curve(e, &t.company_key);
    good.then_some(last).ok_or(Error::BadTerms)
}

fn window_of(e: &Env, p: &Pot) -> Result<(u64, u64), Error> {
    let now = e.ledger().timestamp();
    if now >= p.closes {
        return Err(Error::Closed);
    }
    let today = date::today(now);
    // Both were checked when the pot opened.
    let from = date::day(p.terms.first).unwrap().max(today - 2);
    let to = date::day(p.terms.last).unwrap().min(today);
    if from > to {
        return Err(Error::NotRecent);
    }
    Ok((date::date(from) as u64 * 1_000_000, date::date(to) as u64 * 1_000_000 + 235_959))
}

/// The 18 public values of the proof, in the circuit's order.
fn public_values(e: &Env, r: &Receipt, who: &BytesN<32>, company_key: &BytesN<64>) -> Bytes {
    let mut public = Bytes::new(e);
    for number in [r.cents, r.from, r.to] {
        public.extend_from_array(&[0; 24]);
        public.extend_from_array(&number.to_be_bytes());
    }
    public.extend_from_array(&who.to_array());
    public.extend_from_array(&company_key.to_array());
    public.extend_from_array(&r.root.to_array());
    public.extend_from_array(&r.used.to_array());
    public.extend_from_array(&r.sender.to_array());
    public.extend_from_array(&r.copy.to_array());
    public
}

/// The pot and claim, if that claim is still waiting for an answer.
fn waiting(e: &Env, pot: u32, number: u32) -> Result<(Pot, Claim), Error> {
    let p = load(e, pot)?;
    let claim: Option<Claim> = e.storage().persistent().get(&Key::Claim(pot, number));
    let claim = claim.filter(|c| c.state == State::Waiting).ok_or(Error::NothingWaiting)?;
    Ok((p, claim))
}

/// Puts a waiting claim's money back and frees its receipt.
fn give_back(e: &Env, pot: u32, number: u32, mut p: Pot, mut claim: Claim) {
    let store = e.storage().persistent();
    let share = Key::Share(pot, claim.who.clone());
    p.left += claim.amount;
    store.set(&share, &(store.get::<_, i128>(&share).unwrap() + claim.amount));
    store.remove(&Key::Used(p.company.clone(), claim.used.clone()));
    claim.state = State::Returned;
    store.set(&Key::Claim(pot, number), &claim);
    store.set(&Key::Pot(pot), &p);
}

#[contract]
pub struct Bonafide;

#[contractimpl]
impl Bonafide {
    pub fn __constructor(e: Env, token: Address, verifier: Address, issuers: Vec<Issuer>) {
        e.storage().instance().set(&Key::Token, &token);
        e.storage().instance().set(&Key::Verifier, &verifier);
        // Not in instance storage: only add_till should pay for loading the moduli.
        e.storage().persistent().set(&Key::Issuers, &issuers);
    }

    // ---- the till list: anyone may add a till whose certificate an issuer signed; nobody can remove one ----

    /// Returns the till's place in the list.
    pub fn add_till(e: Env, issuer: u32, certificate: Bytes) -> Result<u32, Error> {
        let (serial, key) = certified(&e, issuer, &certificate)?;
        let store = e.storage().persistent();
        let mut hasher = tree::Hasher::new(&e);
        let leaf = hasher.leaf(&key, &serial, issuer);
        let name = word(&leaf);
        if store.has(&Key::Listed(name.clone())) {
            return Err(Error::TillAlreadyListed);
        }
        let mut list = store.get(&Key::Tree).unwrap_or_else(|| tree::Tree::new(&e));
        let index = list.count;
        if index == 1 << tree::DEPTH {
            return Err(Error::ListFull);
        }
        list.push(&mut hasher, leaf);
        let root = word(&list.root);
        store.set(&Key::Tree, &list);
        store.set(&Key::Leaf(index), &name);
        store.set(&Key::Listed(name.clone()), &index);
        store.set(&Key::Root(root.clone()), &());
        TillAdded { index, leaf: name, root }.publish(&e);
        Ok(index)
    }
    pub fn tills(e: Env) -> u32 {
        e.storage().persistent().get::<_, tree::Tree>(&Key::Tree).map_or(0, |t| t.count)
    }
    pub fn leaf(e: Env, index: u32) -> BytesN<32> {
        e.storage().persistent().get(&Key::Leaf(index)).unwrap()
    }
    /// All zeros while the list is empty; no claim is accepted against that.
    pub fn root(e: Env) -> BytesN<32> {
        let tree = e.storage().persistent().get::<_, tree::Tree>(&Key::Tree);
        tree.map_or_else(|| BytesN::from_array(&e, &[0; 32]), |t| word(&t.root))
    }

    // ---- pots ----

    pub fn open(e: Env, company: Address, terms: Terms) -> Result<u32, Error> {
        company.require_auth();
        let last = check(&e, &terms)?;
        let id: u32 = e.storage().instance().get(&Key::Pots).unwrap_or(0);
        e.storage().instance().set(&Key::Pots, &(id + 1));
        token(&e).transfer(&company, e.current_contract_address(), &terms.budget);
        let pot = Pot { company, left: terms.budget, closes: date::midnight(last + 3), terms };
        e.storage().persistent().set(&Key::Pot(id), &pot);
        Ok(id)
    }
    /// What the invite key in a person's link signs to bind that link to their address.
    pub fn invitation(e: Env, pot: u32, who: Address) -> Bytes {
        let mut message = e.current_contract_address().to_xdr(&e);
        message.extend_from_array(&pot.to_be_bytes());
        message.append(&who.to_xdr(&e));
        message
    }
    /// Needs no authorisation from `who`: only the holder of the link can produce the signature.
    pub fn join(e: Env, pot: u32, who: Address, invite: BytesN<32>, signature: BytesN<64>) -> Result<(), Error> {
        let p = load(&e, pot)?;
        let store = e.storage().persistent();
        let used = Key::Invite(pot, invite.clone());
        let share = Key::Share(pot, who.clone());
        if !p.terms.invites.contains(&invite) || store.has(&used) || store.has(&share) {
            return Err(Error::BadInvite);
        }
        // A wrong signature traps here: the host offers no check that returns false.
        e.crypto().ed25519_verify(&invite, &Self::invitation(e.clone(), pot, who), &signature);
        store.set(&used, &());
        store.set(&share, &p.terms.per_person);
        Ok(())
    }
    /// The number a proof carries so that it fits one contract, one pot and one claimant.
    pub fn who(e: Env, pot: u32, who: Address) -> BytesN<32> {
        let mut hash = e.crypto().sha256(&Self::invitation(e.clone(), pot, who)).to_array();
        hash[0] = 0; // below the field modulus
        BytesN::from_array(&e, &hash)
    }
    /// The purchase times a claim made now may cover, as yyyymmddhhmmss.
    pub fn window(e: Env, pot: u32) -> Result<(u64, u64), Error> {
        window_of(&e, &load(&e, pot)?)
    }
    /// Returns the claim's number in this pot.
    pub fn claim(e: Env, pot: u32, who: Address, receipt: Receipt, proof: Bytes) -> Result<u32, Error> {
        who.require_auth();
        let store = e.storage().persistent();
        let mut p = load(&e, pot)?;
        let now = e.ledger().timestamp();
        if now >= p.closes {
            return Err(Error::Closed);
        }
        let share_key = Key::Share(pot, who.clone());
        let share: i128 = store.get(&share_key).ok_or(Error::NotJoined)?;
        if (receipt.from, receipt.to) != window_of(&e, &p)? {
            return Err(Error::NotRecent);
        }
        if !store.has(&Key::Root(receipt.root.clone())) {
            return Err(Error::UnknownList);
        }
        if !(canonical(&receipt.used) && canonical(&receipt.sender) && canonical(&receipt.copy)) {
            return Err(Error::BadNumber);
        }
        let used = |company: Address| Key::Used(company, receipt.used.clone());
        if store.has(&used(p.company.clone())) || p.terms.also_refuses.iter().any(|c| store.has(&used(c))) {
            return Err(Error::AlreadyUsed);
        }
        // Receipts are in cents; the token may count smaller units.
        let amount = receipt.cents as i128 * 10i128.pow(token(&e).decimals() - 2);
        if receipt.cents == 0 || amount > share {
            return Err(Error::OverAllowance);
        }
        if amount > p.left {
            return Err(Error::NotEnoughLeft);
        }
        let public = public_values(&e, &receipt, &Self::who(e.clone(), pot, who.clone()), &p.terms.company_key);
        let verifier = VerifierClient::new(&e, &e.storage().instance().get(&Key::Verifier).unwrap());
        if !matches!(verifier.try_verify(&public, &proof), Ok(Ok(true))) {
            return Err(Error::BadProof);
        }

        store.set(&used(p.company.clone()), &());
        p.left -= amount;
        store.set(&share_key, &(share - amount));
        store.set(&Key::Pot(pot), &p);
        let number: u32 = store.get(&Key::Claims(pot)).unwrap_or(0);
        store.set(&Key::Claims(pot), &(number + 1));
        let (state, until) =
            if amount <= p.terms.per_receipt { (State::Paid, 0) } else { (State::Waiting, now + WAIT) };
        let Receipt { used, sender, copy, .. } = receipt;
        let claim = Claim { who: who.clone(), amount, state, until, used, sender, copy };
        store.set(&Key::Claim(pot, number), &claim);
        if state == State::Paid {
            pay(&e, &who, amount);
        }
        Claimed { pot, who, number, amount, state }.publish(&e);
        Ok(number)
    }
    pub fn approve(e: Env, pot: u32, number: u32) -> Result<(), Error> {
        let (p, mut claim) = waiting(&e, pot, number)?;
        p.company.require_auth();
        if e.ledger().timestamp() >= claim.until {
            return Err(Error::TooLate);
        }
        // A refused company may have paid this receipt since the claim was made.
        let paid_there = |c: Address| c != p.company && e.storage().persistent().has(&Key::Used(c, claim.used.clone()));
        if p.terms.also_refuses.iter().any(paid_there) {
            return Err(Error::AlreadyUsed);
        }
        claim.state = State::Paid;
        e.storage().persistent().set(&Key::Claim(pot, number), &claim);
        pay(&e, &claim.who, claim.amount);
        Ok(())
    }
    pub fn refuse(e: Env, pot: u32, number: u32) -> Result<(), Error> {
        let (p, claim) = waiting(&e, pot, number)?;
        p.company.require_auth();
        give_back(&e, pot, number, p, claim);
        Ok(())
    }
    /// Anyone may return a claim the company left waiting too long.
    pub fn expire(e: Env, pot: u32, number: u32) -> Result<(), Error> {
        let (p, claim) = waiting(&e, pot, number)?;
        if e.ledger().timestamp() < claim.until {
            return Err(Error::StillOpen);
        }
        give_back(&e, pot, number, p, claim);
        Ok(())
    }
    /// Sends the company what is neither paid nor waiting, once the pot has closed.
    pub fn close(e: Env, pot: u32) -> Result<i128, Error> {
        let mut p = load(&e, pot)?;
        p.company.require_auth();
        if e.ledger().timestamp() < p.closes {
            return Err(Error::StillOpen);
        }
        let left = p.left;
        p.left = 0;
        e.storage().persistent().set(&Key::Pot(pot), &p);
        pay(&e, &p.company, left);
        Ok(left)
    }

    // ---- reading ----

    pub fn pot(e: Env, pot: u32) -> Result<Pot, Error> {
        load(&e, pot)
    }
    pub fn claims(e: Env, pot: u32) -> u32 {
        e.storage().persistent().get(&Key::Claims(pot)).unwrap_or(0)
    }
    pub fn claimed(e: Env, pot: u32, number: u32) -> Result<Claim, Error> {
        load(&e, pot)?;
        e.storage().persistent().get(&Key::Claim(pot, number)).ok_or(Error::NothingWaiting)
    }
    /// What this person may still claim from this pot; nothing if they never joined.
    pub fn share(e: Env, pot: u32, who: Address) -> i128 {
        e.storage().persistent().get(&Key::Share(pot, who)).unwrap_or(0)
    }
}

#[cfg(test)]
mod test;
