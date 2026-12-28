#![no_std]
//! TillSeal pays lunch money for receipts that an Austrian till sealed, without publishing the receipt or whose it is.
//! A company locks money in a pot. A worker's device proves that a listed food till sealed a receipt that day, and
//! the lunch is added to a card that only the worker can read. The contract never sees the receipt, the shop or the
//! card's balance.
use soroban_sdk::{
    contract, contractclient, contractevent, contractimpl, contracttype, crypto::bn254::Bn254Fr, token, xdr::ToXdr,
    Address, Bytes, BytesN, Env, IntoVal, MuxedAddress, Val, Vec, U256,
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
/// A mistyped year must not lock the money away for good.
const FURTHEST_END: i64 = 365;
const MOST_REFUSED: u32 = 10;
const MOST_DAYS_OFF: u32 = 60;
/// About a day, at five seconds a ledger.
const DAY_OF_LEDGERS: u32 = 17_280;
/// The most a lunch may pay and stay tax-free, in cents: at a restaurant and at a grocery shop (LStR 2002, Rz 93-96).
const MEAL: u64 = 800;
const GROCERY: u64 = 200;

#[contracttype]
enum Key {
    Token,
    LunchVerifier,
    CardVerifier,
    /// Who may say which tills sell food.
    Operator,
    Issuers,
    Tree,
    Leaf(u32),
    /// A till, whatever it sells: one till is listed once.
    Listed(BytesN<32>),
    Root(BytesN<32>),
    Pots,
    Pot(u32),
    /// Set once this pot's invite has been used.
    Invite(u32, BytesN<32>),
    Owner(u32, BytesN<32>),
    Cards(u32),
    Card(u32, u32),
    CardRoot(u32, BytesN<32>),
    /// What spending a card changed, in cents. Set once per card.
    Spent(u32, BytesN<32>),
    /// Set for each worker and day that had a lunch, under a code only the worker can work out.
    Day(u32, BytesN<32>),
    Claims(u32),
    Claim(u32, u32),
    /// Set once this company has paid this receipt.
    Used(Address, BytesN<32>),
    Report(u32, BytesN<32>),
}

#[contractevent]
pub struct TillAdded {
    #[topic]
    pub index: u32,
    pub kind: u32,
    pub leaf: BytesN<32>,
    pub root: BytesN<32>,
}

#[contractevent]
pub struct Claimed {
    #[topic]
    pub pot: u32,
    pub number: u32,
    pub amount: i128,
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

fn pay(e: &Env, to: impl Into<MuxedAddress>, amount: i128) {
    token(e).transfer(&e.current_contract_address(), to, &amount);
}

/// Writes an entry and keeps it for as long as the network allows, about half a year. One that runs out after that is not
/// lost: the network restores it for the next call that needs it, and nobody can write it anew in the meantime.
fn save<K: IntoVal<Env, Val>, V: IntoVal<Env, Val>>(e: &Env, key: &K, value: &V) {
    let longest = e.storage().max_ttl();
    e.storage().persistent().set(key, value);
    e.storage().persistent().extend_ttl(key, longest.saturating_sub(DAY_OF_LEDGERS), longest);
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

/// BadTerms unless the pot makes sense. Returns the last day of lunches.
fn check(e: &Env, t: &Terms) -> Result<i64, Error> {
    let (first, last) = date::day(t.first).zip(date::day(t.last)).ok_or(Error::BadTerms)?;
    let today = date::today(e.ledger().timestamp());
    let good = first <= last
        && last >= today
        && t.first / 10_000 == t.last / 10_000
        && last <= today + FURTHEST_END
        && (1..=MEAL).contains(&t.meal)
        && (1..=GROCERY).contains(&t.grocery)
        && t.budget > 0
        && (1..=127).contains(&t.weekdays)
        && t.days_off.len() <= MOST_DAYS_OFF
        && t.days_off.iter().all(|d| date::day(d).is_some())
        && t.also_refuses.len() <= MOST_REFUSED
        && canonical(&t.adviser_key)
        && on_curve(e, &t.adviser_key);
    good.then_some(last).ok_or(Error::BadTerms)
}

/// The days a lunch claimed now may be from: today and the two before, inside the pot.
fn window_of(e: &Env, p: &Pot) -> Result<(u32, u32), Error> {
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
    Ok((date::date(from), date::date(to)))
}

/// A number as one of the proof's public values.
fn put(public: &mut Bytes, number: u64) {
    public.extend_from_array(&[0; 24]);
    public.extend_from_array(&number.to_be_bytes());
}

/// SHA-256 with the first byte zeroed, so that it is below the field modulus.
fn short_hash(e: &Env, bytes: &Bytes) -> BytesN<32> {
    let mut hash = e.crypto().sha256(bytes).to_array();
    hash[0] = 0;
    BytesN::from_array(e, &hash)
}

/// This contract and one of its pots, in bytes.
fn here(e: &Env, pot: u32) -> Bytes {
    let mut bytes = e.current_contract_address().to_xdr(e);
    bytes.extend_from_array(&pot.to_be_bytes());
    bytes
}

fn verified(e: &Env, verifier: Key, public: &Bytes, proof: &Bytes) -> Result<(), Error> {
    let verifier = VerifierClient::new(e, &e.storage().instance().get(&verifier).unwrap());
    matches!(verifier.try_verify(public, proof), Ok(Ok(true))).then_some(()).ok_or(Error::BadProof)
}

/// Appends a leaf to one of the lists and remembers the new root. Returns the leaf's place and the root.
fn append(
    e: &Env,
    hasher: &mut tree::Hasher,
    list: Key,
    leaf: U256,
    place: impl Fn(u32) -> Key,
    known: impl Fn(BytesN<32>) -> Key,
) -> Result<(u32, BytesN<32>), Error> {
    let store = e.storage().persistent();
    let mut tree = store.get(&list).unwrap_or_else(|| tree::Tree::new(e));
    let index = tree.count;
    if index == 1 << tree::DEPTH {
        return Err(Error::ListFull);
    }
    save(e, &place(index), &word(&leaf));
    tree.push(hasher, leaf);
    let root = word(&tree.root);
    save(e, &list, &tree);
    save(e, &known(root.clone()), &());
    Ok((index, root))
}

#[contract]
pub struct TillSeal;

#[contractimpl]
impl TillSeal {
    pub fn __constructor(
        e: Env,
        token: Address,
        lunch_verifier: Address,
        card_verifier: Address,
        operator: Address,
        issuers: Vec<Issuer>,
    ) {
        e.storage().instance().set(&Key::Token, &token);
        e.storage().instance().set(&Key::LunchVerifier, &lunch_verifier);
        e.storage().instance().set(&Key::CardVerifier, &card_verifier);
        e.storage().instance().set(&Key::Operator, &operator);
        // Not in instance storage: only add_till should pay for loading the moduli.
        save(&e, &Key::Issuers, &issuers);
        // Lunches are counted in cents.
        assert!(self::token(&e).decimals() >= 2, "a token without cents");
    }

    // ---- the food tills: a till needs an issuer's certificate and the operator's word that it sells food.
    // Nobody can remove one, and the operator has no say over money. ----

    /// `kind` is 1 for meals and 2 for groceries. Returns the till's place in the list.
    pub fn add_till(e: Env, issuer: u32, certificate: Bytes, kind: u32) -> Result<u32, Error> {
        e.storage().instance().get::<_, Address>(&Key::Operator).unwrap().require_auth();
        if !(1..=2).contains(&kind) {
            return Err(Error::BadKind);
        }
        let (serial, key) = certified(&e, issuer, &certificate)?;
        let mut name = Bytes::from_array(&e, &key);
        name.extend_from_array(&serial);
        name.extend_from_array(&issuer.to_be_bytes());
        let listed = Key::Listed(e.crypto().sha256(&name).to_bytes());
        if e.storage().persistent().has(&listed) {
            return Err(Error::TillAlreadyListed);
        }
        let mut hasher = tree::Hasher::new(&e);
        let leaf = hasher.leaf(&key, &serial, issuer, kind);
        let (index, root) = append(&e, &mut hasher, Key::Tree, leaf.clone(), Key::Leaf, Key::Root)?;
        save(&e, &listed, &index);
        TillAdded { index, kind, leaf: word(&leaf), root }.publish(&e);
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
        let closes = date::midnight(last + 3);
        let pot = Pot { company, left: terms.budget, owed: 0, closes, joined: 0, terms };
        save(&e, &Key::Pot(id), &pot);
        let longest = e.storage().max_ttl();
        e.storage().instance().extend_ttl(longest.saturating_sub(DAY_OF_LEDGERS), longest);
        Ok(id)
    }
    /// Adds the company's money to a pot that is still taking lunches. Returns what is left in it now.
    pub fn top_up(e: Env, pot: u32, amount: i128) -> Result<i128, Error> {
        let mut p = load(&e, pot)?;
        p.company.require_auth();
        if e.ledger().timestamp() >= p.closes {
            return Err(Error::Closed);
        }
        if amount <= 0 {
            return Err(Error::BadAmount);
        }
        p.left = p.left.checked_add(amount).ok_or(Error::BadAmount)?;
        save(&e, &Key::Pot(pot), &p);
        token(&e).transfer(&p.company, e.current_contract_address(), &amount);
        Ok(p.left)
    }
    /// Sends the company what never reached a card, once the pot has closed. Money on cards stays.
    pub fn close(e: Env, pot: u32) -> Result<i128, Error> {
        let mut p = load(&e, pot)?;
        p.company.require_auth();
        if e.ledger().timestamp() < p.closes {
            return Err(Error::StillOpen);
        }
        let left = p.left;
        p.left = 0;
        save(&e, &Key::Pot(pot), &p);
        pay(&e, &p.company, left);
        Ok(left)
    }

    // ---- cards ----

    /// What the pot's inviter signs to let the holder of `invite`'s secret half in.
    pub fn admission(e: Env, pot: u32, invite: BytesN<32>) -> Bytes {
        let mut message = here(&e, pot);
        message.extend_from_array(&invite.to_array());
        message
    }
    /// What the invite key in a person's link signs to bind that link to their card.
    pub fn invitation(e: Env, pot: u32, owner: BytesN<32>, salt: BytesN<32>) -> Bytes {
        let mut message = here(&e, pot);
        message.extend_from_array(&owner.to_array());
        message.extend_from_array(&salt.to_array());
        message
    }
    /// Gives the holder of a link an empty card. Anyone may send it: `pass` is the company's word that this link is one of
    /// its own, and only the link's holder can produce `signature`.
    /// `owner` and `salt` come from the worker's secret, which the contract never sees. Returns the card's place.
    pub fn join(
        e: Env,
        pot: u32,
        invite: BytesN<32>,
        pass: BytesN<64>,
        signature: BytesN<64>,
        owner: BytesN<32>,
        salt: BytesN<32>,
    ) -> Result<u32, Error> {
        let mut p = load(&e, pot)?;
        if e.ledger().timestamp() >= p.closes {
            return Err(Error::Closed);
        }
        let store = e.storage().persistent();
        let used = Key::Invite(pot, invite.clone());
        if store.has(&used) {
            return Err(Error::BadInvite);
        }
        if !(canonical(&owner) && canonical(&salt)) {
            return Err(Error::BadNumber);
        }
        let joined = Key::Owner(pot, owner.clone());
        if store.has(&joined) {
            return Err(Error::AlreadyJoined);
        }
        // A wrong signature traps here: the host offers no check that returns false.
        e.crypto().ed25519_verify(&p.terms.inviter, &Self::admission(e.clone(), pot, invite.clone()), &pass);
        let message = Self::invitation(e.clone(), pot, owner.clone(), salt.clone());
        e.crypto().ed25519_verify(&invite, &message, &signature);
        save(&e, &used, &());
        save(&e, &joined, &());
        p.joined += 1;
        save(&e, &Key::Pot(pot), &p);

        // As the circuits hash a card: nothing taken, nothing on it.
        let mut hasher = tree::Hasher::new(&e);
        let number = |b: &BytesN<32>| U256::from_be_bytes(&e, &b.clone().into());
        let zero = U256::from_u32(&e, 0);
        let amounts = hasher.pair(&zero, &zero);
        let inner = hasher.pair(&amounts, &number(&salt));
        let card = hasher.pair(&number(&owner), &inner);
        let place = |i| Key::Card(pot, i);
        append(&e, &mut hasher, Key::Cards(pot), card, place, |r| Key::CardRoot(pot, r)).map(|(index, _)| index)
    }
    pub fn cards(e: Env, pot: u32) -> u32 {
        e.storage().persistent().get::<_, tree::Tree>(&Key::Cards(pot)).map_or(0, |t| t.count)
    }
    pub fn card(e: Env, pot: u32, index: u32) -> BytesN<32> {
        e.storage().persistent().get(&Key::Card(pot, index)).unwrap()
    }
    /// What spending the card with this one-time code changed, if it was spent. From these a worker's device finds its
    /// card again with nothing but the secret.
    pub fn spent(e: Env, pot: u32, code: BytesN<32>) -> Option<i64> {
        e.storage().persistent().get(&Key::Spent(pot, code))
    }
    /// The number a proof carries so that it fits one contract and one pot.
    pub fn scope(e: Env, pot: u32) -> BytesN<32> {
        short_hash(&e, &here(&e, pot))
    }
    /// The number a cash-out proof carries so that only `to` can be paid. It covers the customer number in an exchange's
    /// M… address too.
    pub fn payee(e: Env, pot: u32, to: MuxedAddress) -> BytesN<32> {
        let mut bytes = here(&e, pot);
        bytes.append(&to.to_xdr(&e));
        short_hash(&e, &bytes)
    }
    /// The first and last day a lunch claimed now may be from, as yyyymmdd.
    pub fn window(e: Env, pot: u32) -> Result<(u32, u32), Error> {
        window_of(&e, &load(&e, pot)?)
    }

    /// Puts a lunch on a card. Nobody signs: the proof says whose card changes, and it can only change that one, so it
    /// does not matter who sends it. Returns the claim's number in this pot.
    pub fn claim(e: Env, pot: u32, lunch: Lunch, proof: Bytes) -> Result<u32, Error> {
        let store = e.storage().persistent();
        let mut p = load(&e, pot)?;
        let (from, to) = window_of(&e, &p)?;
        let number = date::day(lunch.day).filter(|_| (from..=to).contains(&lunch.day)).ok_or(Error::NotRecent)?;
        // Day 0, 1 January 1970, was a Thursday.
        if p.terms.weekdays >> ((number + 3) % 7) & 1 == 0 || p.terms.days_off.contains(lunch.day) {
            return Err(Error::DayOff);
        }
        if !store.has(&Key::Root(lunch.till_root.clone())) {
            return Err(Error::UnknownList);
        }
        if !store.has(&Key::CardRoot(pot, lunch.card_root.clone())) {
            return Err(Error::UnknownCard);
        }
        let numbers = canonical(&lunch.used)
            && canonical(&lunch.sender)
            && canonical(&lunch.copy)
            && canonical(&lunch.spent)
            && canonical(&lunch.card)
            && canonical(&lunch.day_code);
        if !numbers {
            return Err(Error::BadNumber);
        }
        // The order matters to a person reading a refusal: the receipt, then the day, then the card.
        let used = |company: Address| Key::Used(company, lunch.used.clone());
        if store.has(&used(p.company.clone())) || p.terms.also_refuses.iter().any(|c| store.has(&used(c))) {
            return Err(Error::AlreadyUsed);
        }
        let day = Key::Day(pot, lunch.day_code.clone());
        if store.has(&day) {
            return Err(Error::AlreadyToday);
        }
        let spent = Key::Spent(pot, lunch.spent.clone());
        if store.has(&spent) {
            return Err(Error::CardSpent);
        }
        // Lunches are in cents; the token may count smaller units.
        let amount = lunch.cents as i128 * 10i128.pow(token(&e).decimals() - 2);
        if amount > p.left {
            return Err(Error::NotEnoughLeft);
        }

        let t = &p.terms;
        let mut public = Bytes::new(&e);
        for number in [lunch.cents, lunch.day as u64, t.meal, t.grocery] {
            put(&mut public, number);
        }
        public.extend_from_array(&Self::scope(e.clone(), pot).to_array());
        public.extend_from_array(&t.adviser_key.to_array());
        public.extend_from_array(&lunch.till_root.to_array());
        public.extend_from_array(&lunch.used.to_array());
        public.extend_from_array(&lunch.sender.to_array());
        public.extend_from_array(&lunch.copy.to_array());
        for value in [&lunch.card_root, &lunch.spent, &lunch.card, &lunch.day_code] {
            public.extend_from_array(&value.to_array());
        }
        verified(&e, Key::LunchVerifier, &public, &proof)?;

        save(&e, &used(p.company.clone()), &());
        save(&e, &day, &());
        save(&e, &spent, &(lunch.cents as i64));
        let mut hasher = tree::Hasher::new(&e);
        let card = U256::from_be_bytes(&e, &lunch.card.clone().into());
        let place = |i| Key::Card(pot, i);
        append(&e, &mut hasher, Key::Cards(pot), card, place, |r| Key::CardRoot(pot, r))?;
        p.left -= amount;
        p.owed += amount;
        save(&e, &Key::Pot(pot), &p);
        let number: u32 = store.get(&Key::Claims(pot)).unwrap_or(0);
        save(&e, &Key::Claims(pot), &(number + 1));
        let Lunch { day, used, sender, copy, .. } = lunch;
        save(&e, &Key::Claim(pot, number), &Claim { day, amount, used, sender, copy });
        Claimed { pot, number, amount }.publish(&e);
        Ok(number)
    }

    /// Cashes money off a card to `to`, or tells the year's total (`cents` 0, `owner` and `total` shown). Anyone may
    /// send it: the proof fixes who is paid. Works after the pot has closed, because the money is the worker's.
    pub fn spend(e: Env, pot: u32, to: MuxedAddress, change: Change, proof: Bytes) -> Result<(), Error> {
        let store = e.storage().persistent();
        let mut p = load(&e, pot)?;
        if !store.has(&Key::CardRoot(pot, change.card_root.clone())) {
            return Err(Error::UnknownCard);
        }
        if !(canonical(&change.spent) && canonical(&change.card) && canonical(&change.owner)) {
            return Err(Error::BadNumber);
        }
        let spent = Key::Spent(pot, change.spent.clone());
        if store.has(&spent) {
            return Err(Error::CardSpent);
        }
        let amount = change.cents as i128 * 10i128.pow(token(&e).decimals() - 2);
        if amount > p.owed {
            return Err(Error::NotEnoughLeft);
        }

        let mut public = Bytes::new(&e);
        put(&mut public, change.cents);
        public.extend_from_array(&Self::payee(e.clone(), pot, to.clone()).to_array());
        public.extend_from_array(&Self::scope(e.clone(), pot).to_array());
        for value in [&change.card_root, &change.spent, &change.card, &change.owner] {
            public.extend_from_array(&value.to_array());
        }
        put(&mut public, change.total);
        verified(&e, Key::CardVerifier, &public, &proof)?;

        save(&e, &spent, &-(change.cents as i64));
        let mut hasher = tree::Hasher::new(&e);
        let card = U256::from_be_bytes(&e, &change.card.clone().into());
        let place = |i| Key::Card(pot, i);
        append(&e, &mut hasher, Key::Cards(pot), card, place, |r| Key::CardRoot(pot, r))?;
        if change.owner.to_array() != [0; 32] {
            let told = Told { total: change.total, at: e.ledger().timestamp() };
            save(&e, &Key::Report(pot, change.owner), &told);
        }
        if amount > 0 {
            p.owed -= amount;
            save(&e, &Key::Pot(pot), &p);
            pay(&e, to, amount);
        }
        Ok(())
    }

    // ---- reading ----

    pub fn pot(e: Env, pot: u32) -> Result<Pot, Error> {
        load(&e, pot)
    }
    pub fn claims(e: Env, pot: u32) -> u32 {
        e.storage().persistent().get(&Key::Claims(pot)).unwrap_or(0)
    }
    pub fn claimed(e: Env, pot: u32, number: u32) -> Claim {
        e.storage().persistent().get(&Key::Claim(pot, number)).unwrap()
    }
    /// This year's total in cents that a card's owner has told, and when, if they have.
    pub fn report(e: Env, pot: u32, owner: BytesN<32>) -> Option<Told> {
        e.storage().persistent().get(&Key::Report(pot, owner))
    }
}

#[cfg(test)]
mod test;
