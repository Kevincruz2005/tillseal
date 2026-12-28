extern crate std;

use super::*;
use ed25519_dalek::{Signer, SigningKey};
use soroban_poseidon::poseidon2_hash;
use soroban_sdk::{
    crypto::BnScalar,
    symbol_short,
    testutils::{
        storage::{Instance as _, Persistent as _},
        Address as _, Events as _, Ledger as _, MuxedAddress as _,
    },
    token::{Client as Token, StellarAssetClient},
    vec, xdr, Event as _, TryFromVal,
};
use std::vec::Vec as List;

/// Stands in for `contracts/verifier`: keeps the public bytes it was shown. The proof says what it answers.
mod fake {
    use soroban_sdk::{contract, contractimpl, symbol_short, Bytes, Env};

    #[contract]
    pub struct Fake;

    #[contractimpl]
    impl Fake {
        pub fn verify(e: Env, public: Bytes, proof: Bytes) -> bool {
            assert!(proof != Bytes::from_slice(&e, b"trap"));
            e.storage().instance().set(&symbol_short!("public"), &public);
            proof == Bytes::from_slice(&e, b"ok")
        }
    }
}

/// What the circuits compute for two inputs, 1 and 2.
const ONE_TWO: [u8; 32] = [
    0x03, 0x86, 0x82, 0xaa, 0x1c, 0xb5, 0xae, 0x4e, 0x0a, 0x3f, 0x13, 0xda, 0x43, 0x2a, 0x95, 0xc7, 0x7c, 0x5c, 0x11,
    0x1f, 0x6f, 0x03, 0x0f, 0xaf, 0x9c, 0xad, 0x64, 0x1c, 0xe1, 0xed, 0x73, 0x83,
];
/// The circuit's list root for the practice till in `testdata/till.der` (issuer 9, meals) when it is the only one
/// listed, and its card for owner 1 and salt 2 with nothing on it. `web/test/prover.test.js` asserts both.
const ONE_TILL_ROOT: &str = "2ca931a965686a7fe285bffe345bf730788d9dfd0a386922161d856ffb5da443";
const FIRST_CARD: &str = "2afab46246afe87ed6346a96741e34338f9663b1617e6126ae81915bb2bb01a1";

fn hex32(e: &Env, text: &str) -> BytesN<32> {
    BytesN::from_array(e, &core::array::from_fn(|i| u8::from_str_radix(&text[2 * i..2 * i + 2], 16).unwrap()))
}

const TILL: &[u8] = include_bytes!("../testdata/till.der");
const CAFE: &[u8] = include_bytes!("../testdata/cafe.der");
const FAKE: &[u8] = include_bytes!("../testdata/fake.der");
const UNMARKED: &[u8] = include_bytes!("../testdata/unmarked.der");

/// Two points of Grumpkin, x then y: its generator, and the key `circuit/`'s own test proof was locked to.
const KEY_ONE: [[u8; 32]; 2] = [
    [
        0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
        0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x01,
    ],
    [
        0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x02, 0xcf, 0x13, 0x5e, 0x75, 0x06, 0xa4, 0x5d, 0x63, 0x2d, 0x27,
        0x0d, 0x45, 0xf1, 0x18, 0x12, 0x94, 0x83, 0x3f, 0xc4, 0x8d, 0x82, 0x3f, 0x27, 0x2c,
    ],
];
const KEY_TWO: [[u8; 32]; 2] = [
    [
        0x27, 0xaa, 0x34, 0x8a, 0xab, 0xa2, 0x68, 0x1c, 0x19, 0x8e, 0xdf, 0x32, 0x42, 0xc9, 0x84, 0x43, 0x48, 0xc9,
        0xe7, 0x4f, 0x5c, 0x0c, 0x91, 0x90, 0x95, 0xaf, 0x99, 0x87, 0xb6, 0xfa, 0x74, 0xb3,
    ],
    [
        0x02, 0xdd, 0xaa, 0xd4, 0xf1, 0x80, 0x74, 0x60, 0x19, 0xf2, 0x1c, 0xa2, 0x02, 0x83, 0x9b, 0xcd, 0xfe, 0xfa,
        0xce, 0x46, 0x25, 0xd1, 0x5d, 0x20, 0x42, 0x3e, 0xc2, 0x62, 0x77, 0x78, 0x2e, 0xc8,
    ],
];

fn point(e: &Env, k: [[u8; 32]; 2]) -> BytesN<64> {
    BytesN::from_array(e, &core::array::from_fn(|i| k[i / 32][i % 32]))
}

/// One cent in a token with seven decimals.
const CENT: i128 = 100_000;
const DAY: u64 = 86_400;
/// 00:00 in Vienna on 24 December 2026; the clock starts at noon that day.
const XMAS_EVE: u64 = 1_798_066_800;
const NOON: u64 = XMAS_EVE + 43_200;
const TODAY: u32 = 20261224;
/// The pot below runs from 23 to 27 December, so it closes at 00:00 on the 30th.
const CLOSES: u64 = XMAS_EVE + 6 * DAY;

/// A number below the field modulus that is its own name.
fn code(e: &Env, n: u32) -> BytesN<32> {
    let mut b = [0; 32];
    b[28..].copy_from_slice(&n.to_be_bytes());
    BytesN::from_array(e, &b)
}

struct World<'a> {
    e: Env,
    c: TillSealClient<'a>,
    token: Address,
    lunches: Address,
    cards: Address,
    operator: Address,
    company: Address,
    /// Pot 0: 8.00 a meal, 2.00 of groceries, 1,000.00 in all. One worker has joined, with card number 0.
    pot: u32,
}

impl<'a> World<'a> {
    fn new() -> Self {
        let e = Env::default();
        e.mock_all_auths();
        e.ledger().set_timestamp(NOON);
        let token = e.register_stellar_asset_contract_v2(Address::generate(&e)).address();
        let (lunches, cards) = (e.register(fake::Fake, ()), e.register(fake::Fake, ()));
        let (operator, company) = (Address::generate(&e), Address::generate(&e));
        let c = TillSealClient::new(&e, &e.register(TillSeal, (&token, &lunches, &cards, &operator, issuers(&e))));
        c.add_till(&9, &bytes(&e, TILL), &1);
        StellarAssetClient::new(&e, &token).mint(&company, &(1_000_000 * CENT));
        let mut w = World { e, c, token, lunches, cards, operator, company, pot: 0 };
        w.pot = w.c.open(&w.company, &w.terms());
        w.join(w.pot, 1, 1, 2);
        w.adds_up();
        w
    }

    fn terms(&self) -> Terms {
        let e = &self.e;
        Terms {
            first: 20261223,
            last: 20261227,
            meal: 800,
            grocery: 200,
            budget: 100_000 * CENT,
            inviter: invite(e, &inviter()),
            weekdays: 127,
            days_off: vec![e, 20261225],
            also_refuses: vec![e],
            adviser_key: point(e, KEY_ONE),
        }
    }

    fn sign(&self, pot: u32, owner: &BytesN<32>, salt: &BytesN<32>, k: &SigningKey) -> BytesN<64> {
        let message: List<u8> = self.c.invitation(&pot, owner, salt).iter().collect();
        BytesN::from_array(&self.e, &k.sign(&message).to_bytes())
    }

    fn try_join(&self, pot: u32, seed: u8, owner: &BytesN<32>, salt: &BytesN<32>) -> Result<u32, Error> {
        let k = key(seed);
        flat(self.c.try_join(&pot, &invite(&self.e, &k), &self.pass(pot, &k), &self.sign(pot, owner, salt, &k), owner, salt))
    }

    /// The company's word that this link is its own.
    fn pass(&self, pot: u32, link: &SigningKey) -> BytesN<64> {
        let message: List<u8> = self.c.admission(&pot, &invite(&self.e, link)).iter().collect();
        BytesN::from_array(&self.e, &inviter().sign(&message).to_bytes())
    }

    fn join(&self, pot: u32, seed: u8, owner: u32, salt: u32) -> u32 {
        self.try_join(pot, seed, &code(&self.e, owner), &code(&self.e, salt)).unwrap()
    }

    /// The root of a pot's card list, built from the leaves as a worker's device does.
    fn card_root(&self, pot: u32) -> BytesN<32> {
        let e = &self.e;
        let mut hasher = tree::Hasher::new(e);
        let mut list = tree::Tree::new(e);
        for i in 0..self.c.cards(&pot) {
            list.push(&mut hasher, U256::from_be_bytes(e, &self.c.card(&pot, &i).into()));
        }
        word(&list.root)
    }

    /// An honest lunch of today. `n` names its receipt, its day, the card it spends and the card it makes.
    fn lunch(&self, pot: u32, cents: u64, n: u32) -> Lunch {
        let e = &self.e;
        Lunch {
            cents,
            day: TODAY,
            till_root: self.c.root(),
            used: code(e, 1000 + n),
            sender: BytesN::from_array(e, &[2; 64]),
            copy: BytesN::from_array(e, &[3; 224]),
            card_root: self.card_root(pot),
            spent: code(e, 2000 + n),
            card: code(e, 3000 + n),
            day_code: code(e, 4000 + n),
        }
    }

    fn submit(&self, pot: u32, l: &Lunch) -> Result<u32, Error> {
        flat(self.c.try_claim(&pot, l, &bytes(&self.e, b"ok")))
    }

    fn claim(&self, cents: u64, n: u32) -> Result<u32, Error> {
        self.submit(self.pot, &self.lunch(self.pot, cents, n))
    }

    fn change(&self, pot: u32, cents: u64, n: u32) -> Change {
        let e = &self.e;
        Change {
            cents,
            card_root: self.card_root(pot),
            spent: code(e, 5000 + n),
            card: code(e, 6000 + n),
            owner: code(e, 0),
            total: 0,
        }
    }

    fn spend(&self, pot: u32, to: &Address, change: &Change) -> Result<(), Error> {
        flat(self.c.try_spend(&pot, to, change, &bytes(&self.e, b"ok")))
    }

    fn has(&self, who: &Address) -> i128 {
        Token::new(&self.e, &self.token).balance(who)
    }

    fn shown(&self, verifier: &Address) -> Bytes {
        self.e.as_contract(verifier, || self.e.storage().instance().get(&symbol_short!("public")).unwrap())
    }

    /// The contract holds exactly what is left in the pots plus what is on their cards.
    fn adds_up(&self) {
        let mut owed = 0;
        let mut pot = 0;
        while let Ok(Ok(p)) = self.c.try_pot(&pot) {
            assert!(p.left >= 0 && p.owed >= 0);
            owed += p.left + p.owed;
            pot += 1;
        }
        assert_eq!(self.has(&self.c.address), owed);
    }

    fn at(&self, time: u64) {
        self.e.ledger().set_timestamp(time);
    }
}

fn issuers(e: &Env) -> Vec<Issuer> {
    let i = |code, n: &[u8; 512], exponent| Issuer { code, modulus: BytesN::from_array(e, n), exponent };
    vec![e, i(9, include_bytes!("../testdata/issuer.bin"), 65537), i(8, include_bytes!("../testdata/three.bin"), 3)]
}

/// The contract address made of 32 times this byte.
fn contract_address(e: &Env, byte: u8) -> Address {
    let id = xdr::ContractId(xdr::Hash([byte; 32]));
    Address::try_from_val(e, &xdr::ScAddress::Contract(id)).unwrap()
}

fn bytes(e: &Env, b: &[u8]) -> Bytes {
    Bytes::from_slice(e, b)
}

fn key(seed: u8) -> SigningKey {
    SigningKey::from_bytes(&[seed; 32])
}

/// Signs the links of every pot here.
fn inviter() -> SigningKey {
    key(200)
}

fn invite(e: &Env, k: &SigningKey) -> BytesN<32> {
    BytesN::from_array(e, &k.verifying_key().to_bytes())
}

fn flat<T, C: std::fmt::Debug, I: std::fmt::Debug>(r: Result<Result<T, C>, Result<Error, I>>) -> Result<T, Error> {
    match r {
        Ok(Ok(v)) => Ok(v),
        Err(Ok(e)) => Err(e),
        Ok(Err(e)) => panic!("conversion: {e:?}"),
        Err(Err(e)) => panic!("host: {e:?}"),
    }
}

// ---- the till list, and the hashing all three sides share ----

#[test]
fn hashes_like_the_circuit() {
    let e = Env::default();
    let inputs = vec![&e, U256::from_u32(&e, 1), U256::from_u32(&e, 2)];
    let h = poseidon2_hash::<4, BnScalar>(&e, &inputs);
    assert_eq!(h.to_be_bytes(), bytes(&e, &ONE_TWO));
    let mut hasher = tree::Hasher::new(&e);
    let again = hasher.pair(&U256::from_u32(&e, 1), &U256::from_u32(&e, 2));
    assert_eq!(again, h);
    assert_eq!(hasher.pair(&U256::from_u32(&e, 1), &U256::from_u32(&e, 2)), h, "a reused sponge starts afresh");
}

#[test]
fn the_list_has_the_root_the_circuit_computes() {
    let w = World::new();
    assert_eq!(w.c.root(), hex32(&w.e, ONE_TILL_ROOT));
    assert_eq!(w.c.tills(), 1);
    // and the one leaf, paired with zero twenty times, gives that root
    let e = &w.e;
    let mut node = U256::from_be_bytes(e, &w.c.leaf(&0).into());
    let mut hasher = tree::Hasher::new(e);
    for _ in 0..tree::DEPTH {
        node = hasher.pair(&node, &U256::from_u32(e, 0));
    }
    assert_eq!(word(&node), w.c.root());
}

#[test]
fn adding_one_by_one_gives_the_same_tree_as_building_it_whole() {
    let e = Env::default();
    e.cost_estimate().budget().reset_unlimited();
    let mut hasher = tree::Hasher::new(&e);
    let mut list = tree::Tree::new(&e);
    let mut leaves = List::new();
    for i in 1..=9 {
        let leaf = U256::from_u32(&e, 1000 + i);
        leaves.push(leaf.clone());
        list.push(&mut hasher, leaf);
        let mut level = leaves.clone();
        for _ in 0..tree::DEPTH {
            level = level.chunks(2).map(|p| hasher.pair(&p[0], p.get(1).unwrap_or(&U256::from_u32(&e, 0)))).collect();
        }
        assert_eq!((list.count, &list.root), (i, &level[0]), "after {i}");
    }
}

#[test]
fn only_certified_tills_are_listed_once_and_only_by_the_operator() {
    let w = World::new();
    let add = |issuer, der: &[u8], kind| flat(w.c.try_add_till(&issuer, &bytes(&w.e, der), &kind));
    assert_eq!(add(9, TILL, 1), Err(Error::TillAlreadyListed));
    assert_eq!(add(9, TILL, 2), Err(Error::TillAlreadyListed), "one till cannot be both kinds");
    assert_eq!(add(9, FAKE, 1), Err(Error::NotFromTheIssuer));
    assert_eq!(add(8, TILL, 1), Err(Error::NotFromTheIssuer), "another issuer's code");
    assert_eq!(add(9, CAFE, 1), Err(Error::NotFromTheIssuer));
    assert_eq!(add(9, UNMARKED, 1), Err(Error::NotACertificate));
    assert_eq!(add(9, b"not a certificate", 1), Err(Error::NotACertificate));
    assert_eq!(add(9, &[0; 2049], 1), Err(Error::NotACertificate));
    assert_eq!(add(9, &[TILL, &[0]].concat(), 1), Err(Error::NotACertificate));
    for kind in [0, 3, u32::MAX] {
        assert_eq!(add(8, CAFE, kind), Err(Error::BadKind));
    }
    w.e.set_auths(&[]);
    assert!(w.c.try_add_till(&8, &bytes(&w.e, CAFE), &2).is_err(), "nobody else may mark a till");
    assert_eq!(w.c.tills(), 1);

    w.e.mock_all_auths();
    assert_eq!(add(8, CAFE, 2), Ok(1));
    assert_eq!(w.e.auths()[0].0, w.operator);
    assert_ne!(w.c.root(), hex32(&w.e, ONE_TILL_ROOT));
    // A proof made before the cafe joined the list still counts.
    let mut l = w.lunch(w.pot, 100, 1);
    l.till_root = hex32(&w.e, ONE_TILL_ROOT);
    assert_eq!(w.submit(w.pot, &l), Ok(0));
}

#[test]
fn no_byte_of_a_certificate_can_change() {
    let w = World::new();
    for at in 0..CAFE.len() {
        let mut bad = CAFE.to_vec();
        bad[at] ^= 1;
        assert!(w.c.try_add_till(&8, &bytes(&w.e, &bad), &1).is_err(), "byte {at}");
    }
    assert_eq!(w.c.tills(), 1);
}

#[test]
fn bad_terms_are_refused_and_move_no_money() {
    let w = World::new();
    let e = &w.e;
    let before = w.has(&w.company);
    let changes: [fn(&mut Terms, &Env); 14] = [
        |t, _| t.weekdays = 0,
        |t, _| t.weekdays = 128,
        |t, _| t.first = 20261228,
        |t, _| (t.first, t.last) = (20261201, 20261223),
        |t, _| t.last = 20270102, // two calendar years
        |t, _| (t.first, t.last) = (20280101, 20280102),
        |t, _| t.last = 20261232,
        |t, _| t.meal = 801,
        |t, _| t.meal = 0,
        |t, _| t.grocery = 201,
        |t, _| t.grocery = 0,
        |t, _| t.budget = 0,
        |t, e| t.days_off = vec![e, 20261232],
        |t, e| t.adviser_key = BytesN::from_array(e, &[0; 64]),
    ];
    for (i, change) in changes.iter().enumerate() {
        let mut t = w.terms();
        change(&mut t, e);
        assert_eq!(flat(w.c.try_open(&w.company, &t)), Err(Error::BadTerms), "change {i}");
    }
    assert_eq!(w.has(&w.company), before);
    // a second point of the curve is a key too
    let mut t = w.terms();
    t.adviser_key = point(e, KEY_TWO);
    assert_eq!(w.c.open(&w.company, &t), 1);
}

#[test]
fn a_card_starts_empty_and_is_given_once() {
    let w = World::new();
    let e = &w.e;
    assert_eq!(w.c.cards(&w.pot), 1);
    assert_eq!(w.c.card(&w.pot, &0), hex32(e, FIRST_CARD));
    assert_eq!(w.c.pot(&w.pot).joined, 1);
    let (owner, salt) = (code(e, 7), code(e, 8));
    assert_eq!(w.try_join(w.pot, 1, &owner, &salt), Err(Error::BadInvite), "a link works once");
    assert_eq!(w.try_join(w.pot, 2, &code(e, 1), &salt), Err(Error::AlreadyJoined), "one person, one card");
    assert_eq!(w.try_join(w.pot, 2, &BytesN::from_array(e, &MODULUS), &salt), Err(Error::BadNumber));
    assert_eq!(w.try_join(7, 2, &owner, &salt), Err(Error::NoSuchPot));
    // the signature covers the pot, the owner and the salt
    let k = key(2);
    let signature = w.sign(w.pot, &owner, &salt, &k);
    let pass = w.pass(w.pot, &k);
    assert!(w.c.try_join(&w.pot, &invite(e, &k), &pass, &signature, &owner, &code(e, 9)).is_err());
    e.set_auths(&[]); // anyone may send it
    assert_eq!(w.c.join(&w.pot, &invite(e, &k), &pass, &signature, &owner, &salt), 1);
    w.at(CLOSES);
    assert_eq!(w.try_join(w.pot, 3, &code(e, 10), &salt), Err(Error::Closed));
}

#[test]
fn only_the_company_s_own_links_give_a_card() {
    let w = World::new();
    let e = &w.e;
    let other = w.c.open(&w.company, &w.terms());
    let (owner, salt, k) = (code(e, 7), code(e, 8), key(2));
    let signature = w.sign(w.pot, &owner, &salt, &k);
    let join = |pass: &BytesN<64>| w.c.try_join(&w.pot, &invite(e, &k), pass, &signature, &owner, &salt);
    // signed by the link's own key, meant for another pot, meant for another link
    let own: List<u8> = w.c.admission(&w.pot, &invite(e, &k)).iter().collect();
    assert!(join(&BytesN::from_array(e, &k.sign(&own).to_bytes())).is_err());
    assert!(join(&w.pass(other, &k)).is_err());
    assert!(join(&w.pass(w.pot, &key(3))).is_err());
    assert_eq!(w.c.cards(&w.pot), 1);
    assert!(join(&w.pass(w.pot, &k)).is_ok());
}

/// Links are made whenever they are needed, so a pot has no fixed number of people.
#[test]
fn people_can_be_added_while_the_pot_runs() {
    let w = World::new();
    w.claim(800, 1).unwrap();
    for n in 2..=60u32 {
        w.e.cost_estimate().budget().reset_unlimited();
        w.join(w.pot, n as u8, 100 + n, 200 + n);
    }
    assert_eq!((w.c.pot(&w.pot).joined, w.c.cards(&w.pot)), (60, 61));
    assert_eq!(w.c.card(&w.pot, &1), code(&w.e, 3001), "the lunch between them keeps its place");
}

#[test]
fn a_company_adds_money_while_the_pot_is_open() {
    let w = World::new();
    let before = w.has(&w.company);
    assert_eq!(w.c.top_up(&w.pot, &(500 * CENT)), 100_500 * CENT);
    assert_eq!(w.e.auths()[0].0, w.company);
    assert_eq!(w.has(&w.company), before - 500 * CENT);
    w.adds_up();
    for amount in [0, -1, i128::MIN, i128::MAX] {
        assert_eq!(flat(w.c.try_top_up(&w.pot, &amount)), Err(Error::BadAmount));
    }
    assert!(w.c.try_top_up(&w.pot, &(10_000_000 * CENT)).is_err(), "more than the company has");
    assert_eq!(flat(w.c.try_top_up(&7, &1)), Err(Error::NoSuchPot));
    w.e.set_auths(&[]);
    assert!(w.c.try_top_up(&w.pot, &CENT).is_err(), "only the company pays in");
    w.e.mock_all_auths();
    w.at(CLOSES);
    assert_eq!(flat(w.c.try_top_up(&w.pot, &CENT)), Err(Error::Closed));
    assert_eq!(w.c.close(&w.pot), 100_500 * CENT);
    w.adds_up();
}

// ---- the real verifier ----

/// Nothing stands in for anything here: real proofs, made by `scripts/proofs.mjs`, go through this contract and the real
/// verifier, and the contract builds the public values itself.
#[test]
fn real_proofs_pay_a_lunch_and_a_cash_out() {
    let e = Env::default();
    e.cost_estimate().budget().reset_unlimited();
    e.mock_all_auths();
    e.ledger().set_timestamp(NOON);
    let fixed = |byte: u8| contract_address(&e, byte);
    let token = e.register_stellar_asset_contract_v2(Address::generate(&e)).address();
    let verifier = |key: &[u8]| e.register(verifier::Verifier, (bytes(&e, key),));
    let lunches = verifier(include_bytes!("../../../web/artifacts/lunch.vk"));
    let cards = verifier(include_bytes!("../../../web/artifacts/card.vk"));
    let modulus = BytesN::from_array(&e, include_bytes!("../testdata/proofs/issuer.bin"));
    let trusted = vec![&e, Issuer { code: 9, modulus, exponent: 65537 }];
    let (company, to) = (Address::generate(&e), fixed(8));
    let c = TillSealClient::new(
        &e,
        &e.register_at(&fixed(7), TillSeal, (&token, &lunches, &cards, &Address::generate(&e), trusted)),
    );
    c.add_till(&9, &bytes(&e, include_bytes!("../testdata/proofs/till.der")), &1);
    StellarAssetClient::new(&e, &token).mint(&company, &(1_000 * CENT * 100));

    let public: &[u8; 704] = include_bytes!("../testdata/proofs/lunch_public");
    let word = |i: usize| BytesN::<32>::from_array(&e, public[32 * i..][..32].try_into().unwrap());
    let terms = Terms {
        first: 20261223,
        last: 20261227,
        meal: 800,
        grocery: 200,
        budget: 500 * CENT * 100,
        inviter: invite(&e, &inviter()),
        weekdays: 127,
        days_off: vec![&e],
        also_refuses: vec![&e],
        adviser_key: BytesN::from_array(&e, public[160..224].try_into().unwrap()),
    };
    let pots = [c.open(&company, &terms), c.open(&company, &terms)];
    let (owner, salt) = include_bytes!("../testdata/proofs/join").split_at(32);
    let [owner, salt] = [owner, salt].map(|half| BytesN::<32>::from_array(&e, half.try_into().unwrap()));
    let sign = |k: &SigningKey, message: Bytes| {
        BytesN::from_array(&e, &k.sign(&message.iter().collect::<List<u8>>()).to_bytes())
    };
    for pot in pots {
        let link = invite(&e, &key(1));
        let pass = sign(&inviter(), c.admission(&pot, &link));
        c.join(&pot, &link, &pass, &sign(&key(1), c.invitation(&pot, &owner, &salt)), &owner, &salt);
    }

    let lunch = Lunch {
        cents: 800,
        day: TODAY,
        till_root: word(7),
        used: word(8),
        sender: BytesN::from_array(&e, public[288..352].try_into().unwrap()),
        copy: BytesN::from_array(&e, public[352..576].try_into().unwrap()),
        card_root: word(18),
        spent: word(19),
        card: word(20),
        day_code: word(21),
    };
    let proof = bytes(&e, include_bytes!("../testdata/proofs/lunch_proof"));
    let claim = |pot: u32, l: &Lunch| flat(c.try_claim(&pot, l, &proof));
    // The same proof for more money, for another day, for a card of someone's own making, or in another pot.
    let changed = [
        Lunch { cents: 8000, ..lunch.clone() },
        Lunch { day: TODAY - 1, ..lunch.clone() },
        Lunch { card: code(&e, 5), ..lunch.clone() },
        Lunch { used: code(&e, 5), ..lunch.clone() },
        Lunch { copy: BytesN::from_array(&e, &[0; 224]), ..lunch.clone() },
    ];
    for (i, l) in changed.iter().enumerate() {
        assert_eq!(claim(pots[0], l), Err(Error::BadProof), "change {i}");
    }
    assert_eq!(claim(pots[1], &lunch), Err(Error::BadProof), "another pot");
    assert_eq!(claim(pots[0], &lunch), Ok(0));
    assert_eq!(claim(pots[0], &lunch), Err(Error::AlreadyUsed));

    let public: &[u8; 256] = include_bytes!("../testdata/proofs/card_public");
    let word = |i: usize| BytesN::<32>::from_array(&e, public[32 * i..][..32].try_into().unwrap());
    let change = Change { cents: 500, card_root: word(3), spent: word(4), card: word(5), owner: word(6), total: 0 };
    let proof = bytes(&e, include_bytes!("../testdata/proofs/card_proof"));
    let spend = |to: &MuxedAddress, change: &Change| flat(c.try_spend(&pots[0], to, change, &proof));
    let more = Change { cents: 800, ..change.clone() };
    assert_eq!(spend(&(&to).into(), &more), Err(Error::BadProof), "more than was proved");
    assert_eq!(spend(&(&company).into(), &change), Err(Error::BadProof), "to someone else");
    assert_eq!(spend(&MuxedAddress::new(&to, 1), &change), Err(Error::BadProof), "to a customer of that address");
    assert_eq!(spend(&(&to).into(), &change), Ok(()));
    assert_eq!(Token::new(&e, &token).balance(&to), 500 * CENT);
    assert_eq!(c.pot(&pots[0]).owed, 300 * CENT);
}

/// Everything a call writes is kept for the longest the network allows, and running out does not free a one-time code.
#[test]
fn what_is_written_lasts_and_a_used_receipt_stays_used() {
    let w = World::new();
    let e = &w.e;
    let first = w.lunch(w.pot, 800, 1);
    w.submit(w.pot, &first).unwrap();
    let ch = w.change(w.pot, 300, 1);
    w.spend(w.pot, &w.company, &ch).unwrap();
    let longest = e.as_contract(&w.c.address, || e.storage().max_ttl());
    let left = || {
        e.as_contract(&w.c.address, || {
            let keys = [
                Key::Pot(0), Key::Cards(0), Key::Card(0, 0), Key::Card(0, 1), Key::Card(0, 2), Key::Claims(0), Key::Claim(0, 0),
                Key::Used(w.company.clone(), first.used.clone()), Key::Day(0, first.day_code.clone()),
                Key::Spent(0, first.spent.clone()), Key::Spent(0, ch.spent.clone()), Key::Owner(0, code(e, 1)),
                Key::Invite(0, invite(e, &key(1))), Key::CardRoot(0, first.card_root.clone()), Key::Issuers, Key::Tree, Key::Leaf(0),
                Key::Root(first.till_root.clone()),
            ];
            keys.iter().map(|k| e.storage().persistent().get_ttl(k)).chain([e.storage().instance().get_ttl()]).min().unwrap()
        })
    };
    assert_eq!(left(), longest);
    // Past the end of all of it. The test host restores what is read, as the network does.
    e.ledger().set_sequence_number(e.ledger().sequence() + longest + 1);
    let again = Lunch { used: first.used.clone(), ..w.lunch(w.pot, 500, 2) };
    assert_eq!(w.submit(w.pot, &again), Err(Error::AlreadyUsed));
    assert_eq!(w.spend(w.pot, &w.company, &ch), Err(Error::CardSpent));
    assert_eq!(w.claim(500, 3), Ok(1));
    w.adds_up();
}

/// An exchange gives each customer a number inside one shared address. The proof fixes the number too.
#[test]
fn a_cash_out_can_go_to_an_exchange_customer() {
    let w = World::new();
    w.claim(800, 1).unwrap();
    let to = Address::generate(&w.e);
    let customer = |id: u64| MuxedAddress::new(to.clone(), id);
    assert_ne!(w.c.payee(&w.pot, &customer(1)), w.c.payee(&w.pot, &customer(2)));
    assert_ne!(w.c.payee(&w.pot, &customer(1)), w.c.payee(&w.pot, &to));
    flat(w.c.try_spend(&w.pot, &customer(1), &w.change(w.pot, 300, 1), &bytes(&w.e, b"ok"))).unwrap();
    assert_eq!(w.has(&to), 300 * CENT);
    w.adds_up();
}

#[test]
fn the_lunch_verifier_sees_exactly_these_704_bytes() {
    let w = World::new();
    let e = &w.e;
    let l = w.lunch(w.pot, 650, 1);
    assert_eq!(w.submit(w.pot, &l), Ok(0));
    let mut want = Bytes::new(e);
    for number in [650, TODAY as u64, 800, 200] {
        put(&mut want, number);
    }
    want.extend_from_array(&w.c.scope(&w.pot).to_array());
    want.extend_from_array(&w.terms().adviser_key.to_array());
    want.extend_from_array(&l.till_root.to_array());
    want.extend_from_array(&l.used.to_array());
    want.extend_from_array(&l.sender.to_array());
    want.extend_from_array(&l.copy.to_array());
    for v in [l.card_root, l.spent, l.card, l.day_code] {
        want.extend_from_array(&v.to_array());
    }
    assert_eq!(want.len(), 704);
    assert_eq!(w.shown(&w.lunches), want);
}

#[test]
fn the_card_verifier_sees_exactly_these_256_bytes() {
    let w = World::new();
    let e = &w.e;
    w.claim(800, 1).unwrap();
    let to = Address::generate(e);
    let mut ch = w.change(w.pot, 300, 1);
    (ch.owner, ch.total) = (code(e, 1), 800);
    w.spend(w.pot, &to, &ch).unwrap();
    let mut want = Bytes::new(e);
    put(&mut want, 300);
    want.extend_from_array(&w.c.payee(&w.pot, &to).to_array());
    want.extend_from_array(&w.c.scope(&w.pot).to_array());
    for v in [ch.card_root, ch.spent, ch.card, ch.owner] {
        want.extend_from_array(&v.to_array());
    }
    put(&mut want, 800);
    assert_eq!(want.len(), 256);
    assert_eq!(w.shown(&w.cards), want);
    assert_ne!(w.c.payee(&w.pot, &to), w.c.payee(&w.pot, &w.company));
    let other = w.c.open(&w.company, &w.terms());
    assert_ne!(w.c.scope(&w.pot), w.c.scope(&other));
}

#[test]
fn a_lunch_lands_on_the_card_without_anyone_signing() {
    let w = World::new();
    let e = &w.e;
    let l = w.lunch(w.pot, 800, 1);
    e.set_auths(&[]);
    assert_eq!(w.submit(w.pot, &l), Ok(0));
    let event = Claimed { pot: w.pot, number: 0, amount: 800 * CENT };
    assert_eq!(e.events().all().filter_by_contract(&w.c.address), [event.to_xdr(e, &w.c.address)]);
    let p = w.c.pot(&w.pot);
    assert_eq!((p.left, p.owed), (99_200 * CENT, 800 * CENT));
    assert_eq!((w.c.cards(&w.pot), w.c.card(&w.pot, &1)), (2, l.card.clone()));
    assert_eq!(w.c.spent(&w.pot, &l.spent), Some(800));
    assert_eq!(w.c.spent(&w.pot, &l.card), None);
    let c = w.c.claimed(&w.pot, &0);
    assert_eq!((c.day, c.amount, c.used, c.sender, c.copy), (TODAY, 800 * CENT, l.used, l.sender, l.copy));
    w.adds_up();
}

#[test]
fn a_receipt_a_day_and_a_card_are_each_used_once() {
    let w = World::new();
    let e = &w.e;
    let first = w.lunch(w.pot, 500, 1);
    w.submit(w.pot, &first).unwrap();
    let fresh = w.lunch(w.pot, 500, 2);
    // each refusal in the order a reader would expect, the earlier rule first
    let again = Lunch {
        used: first.used.clone(),
        day_code: first.day_code.clone(),
        spent: first.spent.clone(),
        ..fresh.clone()
    };
    assert_eq!(w.submit(w.pot, &again), Err(Error::AlreadyUsed));
    let again = Lunch { day_code: first.day_code.clone(), spent: first.spent.clone(), ..fresh.clone() };
    assert_eq!(w.submit(w.pot, &again), Err(Error::AlreadyToday));
    let again = Lunch { spent: first.spent.clone(), ..fresh.clone() };
    assert_eq!(w.submit(w.pot, &again), Err(Error::CardSpent));
    assert_eq!(w.submit(w.pot, &fresh), Ok(1));

    // the company's other pot refuses the receipt too, as does a company that names this one
    let other = w.c.open(&w.company, &w.terms());
    w.join(other, 1, 1, 2);
    let r = Lunch { used: first.used.clone(), ..w.lunch(other, 500, 3) };
    assert_eq!(w.submit(other, &r), Err(Error::AlreadyUsed));
    let rival = Address::generate(e);
    StellarAssetClient::new(e, &w.token).mint(&rival, &(200_000 * CENT));
    let mut t = w.terms();
    let apart = w.c.open(&rival, &t);
    t.also_refuses = vec![e, w.company.clone()];
    let strict = w.c.open(&rival, &t);
    w.join(apart, 1, 1, 2);
    w.join(strict, 1, 1, 2);
    let r = Lunch { used: first.used.clone(), ..w.lunch(strict, 500, 4) };
    assert_eq!(w.submit(strict, &r), Err(Error::AlreadyUsed));
    let r = Lunch { used: first.used.clone(), ..w.lunch(apart, 500, 4) };
    assert_eq!(w.submit(apart, &r), Ok(0), "companies that do not list each other are apart");
    w.adds_up();
}

#[test]
fn only_today_and_two_days_back_and_never_a_day_off() {
    let w = World::new();
    assert_eq!(w.c.window(&w.pot), (20261223, 20261224));
    let l = w.lunch(w.pot, 100, 1);
    for day in [20261222, 20261225, 20261227, 0, u32::MAX] {
        assert_eq!(w.submit(w.pot, &Lunch { day, ..l.clone() }), Err(Error::NotRecent), "{day}");
    }
    w.at(NOON + DAY);
    assert_eq!(w.submit(w.pot, &Lunch { day: 20261225, ..l.clone() }), Err(Error::DayOff));
    w.at(CLOSES - 1);
    assert_eq!(w.c.window(&w.pot), (20261227, 20261227));
    assert_eq!(w.submit(w.pot, &Lunch { day: 20261227, ..l.clone() }), Ok(0));
    w.at(CLOSES);
    assert_eq!(w.c.try_window(&w.pot), Err(Ok(Error::Closed)));
    assert_eq!(w.submit(w.pot, &l), Err(Error::Closed));
    assert_eq!(w.c.try_window(&9), Err(Ok(Error::NoSuchPot)));
}

#[test]
fn lunch_money_only_on_the_company_s_weekdays() {
    let w = World::new();
    let mut t = w.terms();
    t.weekdays = 0b001_1111; // Monday to Friday
    t.days_off = vec![&w.e];
    let pot = w.c.open(&w.company, &t);
    w.join(pot, 1, 1, 2);
    // 24 December 2026 is a Thursday; the 26th and 27th are the weekend
    for (at, day, open) in [
        (NOON, 20261224, true),
        (NOON + DAY, 20261225, true),
        (NOON + 2 * DAY, 20261226, false),
        (NOON + 3 * DAY, 20261227, false),
    ] {
        w.at(at);
        let l = Lunch { day, ..w.lunch(pot, 100, day) };
        assert_eq!(w.submit(pot, &l).err(), (!open).then_some(Error::DayOff), "{day}");
    }
    w.adds_up();
}

#[test]
fn a_claim_needs_a_known_list_card_numbers_and_money() {
    let w = World::new();
    let e = &w.e;
    let l = w.lunch(w.pot, 100, 1);
    let unknown = code(e, 9);
    assert_eq!(w.submit(w.pot, &Lunch { till_root: unknown.clone(), ..l.clone() }), Err(Error::UnknownList));
    assert_eq!(w.submit(w.pot, &Lunch { card_root: unknown, ..l.clone() }), Err(Error::UnknownCard));
    let big = BytesN::from_array(e, &MODULUS);
    for (i, bad) in [
        Lunch { used: big.clone(), ..l.clone() },
        Lunch { spent: big.clone(), ..l.clone() },
        Lunch { card: big.clone(), ..l.clone() },
        Lunch { day_code: big.clone(), ..l.clone() },
        Lunch { sender: BytesN::from_array(e, &[0xff; 64]), ..l.clone() },
        Lunch { copy: BytesN::from_array(e, &[0xff; 224]), ..l.clone() },
    ]
    .into_iter()
    .enumerate()
    {
        assert_eq!(w.submit(w.pot, &bad), Err(Error::BadNumber), "number {i}");
    }
    let mut t = w.terms();
    t.budget = 150 * CENT;
    let small = w.c.open(&w.company, &t);
    w.join(small, 1, 1, 2);
    assert_eq!(w.submit(small, &w.lunch(small, 151, 1)), Err(Error::NotEnoughLeft));
    for proof in [&b"no"[..], b"trap", b""] {
        let got = flat(w.c.try_claim(&w.pot, &l, &bytes(e, proof)));
        assert_eq!(got, Err(Error::BadProof));
    }
    assert_eq!((w.c.claims(&w.pot), w.c.cards(&w.pot), w.c.spent(&w.pot, &l.spent)), (0, 1, None));
    assert_eq!(w.submit(w.pot, &l), Ok(0));
    w.adds_up();
}

#[test]
fn a_card_is_cashed_out_once_and_only_up_to_what_is_on_cards() {
    let w = World::new();
    let e = &w.e;
    let to = Address::generate(e);
    w.claim(800, 1).unwrap();
    let ch = w.change(w.pot, 500, 1);
    assert_eq!(w.spend(w.pot, &to, &Change { cents: 801, ..ch.clone() }), Err(Error::NotEnoughLeft));
    assert_eq!(w.spend(w.pot, &to, &Change { card_root: code(e, 9), ..ch.clone() }), Err(Error::UnknownCard));
    let big = BytesN::from_array(e, &MODULUS);
    assert_eq!(w.spend(w.pot, &to, &Change { card: big, ..ch.clone() }), Err(Error::BadNumber));
    for proof in [&b"no"[..], b"trap"] {
        assert_eq!(flat(w.c.try_spend(&w.pot, &to, &ch, &bytes(e, proof))), Err(Error::BadProof));
    }
    assert_eq!((w.has(&to), w.c.pot(&w.pot).owed), (0, 800 * CENT));
    e.set_auths(&[]); // nobody signs
    w.spend(w.pot, &to, &ch).unwrap();
    assert_eq!((w.has(&to), w.c.pot(&w.pot).owed), (500 * CENT, 300 * CENT));
    assert_eq!(w.c.spent(&w.pot, &ch.spent), Some(-500));
    assert_eq!(w.spend(w.pot, &to, &w.change(w.pot, 1, 1)), Err(Error::CardSpent));
    assert_eq!(w.c.cards(&w.pot), 3);
    w.adds_up();
}

#[test]
fn a_report_tells_the_total_and_moves_nothing() {
    let w = World::new();
    let e = &w.e;
    w.claim(800, 1).unwrap();
    assert_eq!(w.c.report(&w.pot, &code(e, 1)), None);
    let mut ch = w.change(w.pot, 0, 1);
    (ch.owner, ch.total) = (code(e, 1), 800);
    w.spend(w.pot, &Address::generate(e), &ch).unwrap();
    assert_eq!(w.c.report(&w.pot, &code(e, 1)), Some(Told { total: 800, at: NOON }));
    assert_eq!(w.c.pot(&w.pot).owed, 800 * CENT);
    assert_eq!(w.c.spent(&w.pot, &ch.spent), Some(0));
    // A later lunch does not change what was told: its time says how old it is.
    w.at(NOON + DAY);
    w.submit(w.pot, &Lunch { day: TODAY, ..w.lunch(w.pot, 800, 2) }).unwrap();
    assert_eq!(w.c.report(&w.pot, &code(e, 1)), Some(Told { total: 800, at: NOON }));
    w.adds_up();
}

#[test]
fn closing_returns_what_never_reached_a_card_and_cards_stay_good() {
    let w = World::new();
    w.claim(800, 1).unwrap();
    let before = w.has(&w.company);
    w.at(CLOSES - 1);
    assert_eq!(w.c.try_close(&w.pot), Err(Ok(Error::StillOpen)));
    w.at(CLOSES);
    w.e.set_auths(&[]);
    assert!(w.c.try_close(&w.pot).is_err(), "only the company closes");
    w.e.mock_all_auths();
    assert_eq!(w.c.close(&w.pot), 99_200 * CENT);
    assert_eq!(w.e.auths()[0].0, w.company);
    assert_eq!(w.has(&w.company), before + 99_200 * CENT);
    assert_eq!(w.c.close(&w.pot), 0);
    let to = Address::generate(&w.e);
    w.spend(w.pot, &to, &w.change(w.pot, 800, 1)).unwrap();
    assert_eq!(w.has(&to), 800 * CENT);
    w.adds_up();
}

#[test]
fn only_the_company_opens_its_pot() {
    let w = World::new();
    w.e.set_auths(&[]);
    assert!(w.c.try_open(&w.company, &w.terms()).is_err());
}

/// Random lunches, cash-outs, top-ups, closes and jumps in time: the contract always holds exactly what it owes.
#[test]
fn walk_the_money_always_adds_up() {
    let mut seen = [0u32; 3]; // lunches, cash-outs, closes
    for seed in 1u64..=20 {
        let w = World::new();
        let to = Address::generate(&w.e);
        let mut x = seed.wrapping_mul(0x9e3779b97f4a7c15);
        let mut now = NOON;
        for step in 1..=40u32 {
            w.e.cost_estimate().budget().reset_unlimited();
            x ^= x << 13;
            x ^= x >> 7;
            x ^= x << 17;
            match x % 5 {
                0 => {
                    if let Ok(Ok((_, day))) = w.c.try_window(&w.pot) {
                        let l = Lunch { day, ..w.lunch(w.pot, 1 + (x >> 16) % 800, step) };
                        seen[0] += w.submit(w.pot, &l).is_ok() as u32;
                    }
                }
                1 => seen[1] += w.spend(w.pot, &to, &w.change(w.pot, 1 + (x >> 16) % 900, step)).is_ok() as u32,
                4 => {
                    let _ = w.c.try_top_up(&w.pot, &((x >> 16) as i128 % 900 * CENT));
                }
                2 => seen[2] += matches!(w.c.try_close(&w.pot), Ok(Ok(v)) if v > 0) as u32,
                _ => {
                    now += (x >> 24) % DAY;
                    w.at(now);
                }
            }
            w.adds_up();
        }
    }
    assert!(seen.iter().all(|&n| n > 0), "a path was never reached: {seen:?}");
}

// ---- the calendar ----

#[test]
fn days_and_their_numbers_agree() {
    let first = date::day(19700101).unwrap();
    assert_eq!(first, 0);
    assert_eq!((date::day(20000101), date::day(20260101)), (Some(10957), Some(20454)));
    let mut previous = 0;
    for n in 0..date::day(21010101).unwrap() {
        let v = date::date(n);
        assert!(v > previous);
        assert_eq!(date::day(v), Some(n));
        previous = v;
    }
    for bad in [20260229, 21000229, 20260431, 20260001, 20261301, 20260100, 19691231, 100000101, 0, u32::MAX] {
        assert_eq!(date::day(bad), None, "{bad}");
    }
    assert!(date::day(20280229).is_some() && date::day(20000229).is_some());
}

#[test]
fn midnight_in_vienna_follows_the_summer_clock() {
    // from Python's zoneinfo, Europe/Vienna
    for (day, utc) in [
        (20261224, XMAS_EVE),
        (20260329, 1_774_738_800),
        (20260330, 1_774_821_600),
        (20261025, 1_792_879_200),
        (20261026, 1_792_969_200),
        (20270101, 1_798_758_000),
        (20271031, 1_824_933_600),
        (20271101, 1_825_023_600),
        (20280229, 1_835_391_600),
        (20280301, 1_835_478_000),
        (20280326, 1_837_638_000),
        (20280327, 1_837_720_800),
    ] {
        let n = date::day(day).unwrap();
        assert_eq!(date::midnight(n), utc, "{day}");
        assert_eq!((date::today(utc - 1), date::today(utc)), (n - 1, n), "{day}");
    }
    for n in date::day(20200101).unwrap()..date::day(20600101).unwrap() {
        assert_eq!((date::today(date::midnight(n) - 1), date::today(date::midnight(n))), (n - 1, n));
    }
}

#[test]
fn the_window_and_closing_turn_with_vienna_s_days_across_a_clock_change() {
    // turn: a Vienna midnight next to the change; then the window a second before it and from it on
    for (start, (first, last), turn, before, after, closes) in [
        // 29 March 2026 is 23 hours long
        (1_774_700_000, (20260328, 20260330), 1_774_821_600, (20260328, 20260329), (20260328, 20260330), 1_775_080_800),
        // 25 October 2026 is 25 hours long
        (1_792_840_000, (20261024, 20261027), 1_792_969_200, (20261024, 20261025), (20261024, 20261026), 1_793_314_800),
    ] {
        let w = World::new();
        w.at(start);
        let mut t = w.terms();
        (t.first, t.last) = (first, last);
        let pot = w.c.open(&w.company, &t);
        w.at(turn - 1);
        assert_eq!(w.c.window(&pot), before);
        w.at(turn);
        assert_eq!(w.c.window(&pot), after);
        assert_eq!(w.c.pot(&pot).closes, closes);
    }
}

// ---- what it costs on chain ----

/// Passes a claim's proof on to the real verifier, with the public values that proof was made for, so that one
/// measured transaction holds both the contract's work and a real proof check.
mod forward {
    use soroban_sdk::{contract, contractimpl, symbol_short, vec, Address, Bytes, Env, IntoVal, Symbol};

    #[contract]
    pub struct Forward;

    #[contractimpl]
    impl Forward {
        pub fn __constructor(e: Env, real: Address, public: Bytes) {
            e.storage().instance().set(&symbol_short!("real"), &real);
            e.storage().instance().set(&symbol_short!("public"), &public);
        }
        pub fn verify(e: Env, _public: Bytes, proof: Bytes) -> bool {
            let real: Address = e.storage().instance().get(&symbol_short!("real")).unwrap();
            let public: Bytes = e.storage().instance().get(&symbol_short!("public")).unwrap();
            e.invoke_contract(&real, &Symbol::new(&e, "verify"), vec![&e, public.into_val(&e), proof.into_val(&e)])
        }
    }
}

/// `stellar contract build && cargo test -p tillseal measure -- --ignored --nocapture`
#[test]
#[ignore = "needs the built wasm"]
fn measure() {
    let wasm = |name: &str| {
        let path = std::format!("{}/../../target/wasm32v1-none/release/{name}.wasm", env!("CARGO_MANIFEST_DIR"));
        std::fs::read(path).expect("run `stellar contract build` first")
    };
    let e = Env::default(); // mainnet limits are enforced: going over panics
    e.mock_all_auths();
    e.ledger().set_timestamp(NOON);
    let show = |what: &str| {
        let r = e.cost_estimate().resources();
        std::println!(
            "{what}: {} instructions, {} bytes of memory, {} entries written ({} bytes), {} read",
            r.instructions,
            r.mem_bytes,
            r.write_entries,
            r.write_bytes,
            r.memory_read_entries + r.disk_read_entries,
        );
    };
    let token = e.register_stellar_asset_contract_v2(Address::generate(&e)).address();
    let checker = |key: &[u8], public: &[u8]| {
        let real = e.register(wasm("verifier").as_slice(), (bytes(&e, key),));
        e.register(forward::Forward, (&real, bytes(&e, public)))
    };
    let lunches = checker(
        include_bytes!("../../../web/artifacts/lunch.vk"),
        include_bytes!("../../verifier/testdata/public_inputs"),
    );
    let cards = checker(
        include_bytes!("../../../web/artifacts/card.vk"),
        include_bytes!("../../verifier/testdata/card_public_inputs"),
    );
    let contract = wasm("tillseal");
    std::println!("tillseal.wasm: {} bytes", contract.len());
    let operator = Address::generate(&e);
    let c =
        TillSealClient::new(&e, &e.register(contract.as_slice(), (&token, &lunches, &cards, &operator, issuers(&e))));
    c.add_till(&9, &bytes(&e, TILL), &1);
    show("add_till, first, exponent 65537");
    c.add_till(&8, &bytes(&e, CAFE), &2);
    show("add_till, second, exponent 3");

    // the largest pot the rules allow
    let company = Address::generate(&e);
    StellarAssetClient::new(&e, &token).mint(&company, &(100_000 * CENT));
    let mut also_refuses = vec![&e];
    (0..10).for_each(|_| also_refuses.push_back(Address::generate(&e)));
    let mut days_off = vec![&e];
    (1..=30).for_each(|d| days_off.push_back(20261100 + d));
    let pot = c.open(
        &company,
        &Terms {
            first: 20261223,
            last: 20261227,
            meal: 800,
            grocery: 200,
            budget: 100_000 * CENT,
            inviter: invite(&e, &inviter()),
            weekdays: 127,
            days_off,
            also_refuses,
            adviser_key: point(&e, KEY_ONE),
        },
    );
    show("open");
    let (owner, salt) = (code(&e, 1), code(&e, 2));
    let message: List<u8> = c.invitation(&pot, &owner, &salt).iter().collect();
    let signature = BytesN::from_array(&e, &key(1).sign(&message).to_bytes());
    let message: List<u8> = c.admission(&pot, &invite(&e, &key(1))).iter().collect();
    let pass = BytesN::from_array(&e, &inviter().sign(&message).to_bytes());
    c.join(&pot, &invite(&e, &key(1)), &pass, &signature, &owner, &salt);
    show("join");
    let card_root = || {
        let mut hasher = tree::Hasher::new(&e);
        let mut list = tree::Tree::new(&e);
        (0..c.cards(&pot)).for_each(|i| list.push(&mut hasher, U256::from_be_bytes(&e, &c.card(&pot, &i).into())));
        word(&list.root)
    };

    let l = Lunch {
        cents: 800,
        day: TODAY,
        till_root: c.root(),
        used: code(&e, 3),
        sender: BytesN::from_array(&e, &[2; 64]),
        copy: BytesN::from_array(&e, &[3; 224]),
        card_root: card_root(),
        spent: code(&e, 4),
        card: code(&e, 5),
        day_code: code(&e, 6),
    };
    c.claim(&pot, &l, &bytes(&e, include_bytes!("../../verifier/testdata/proof")));
    show("claim (a lunch)");
    let change = Change {
        cents: 500,
        card_root: card_root(),
        spent: code(&e, 7),
        card: code(&e, 8),
        owner: code(&e, 1),
        total: 800,
    };
    c.spend(&pot, &company, &change, &bytes(&e, include_bytes!("../../verifier/testdata/card_proof")));
    show("spend (cash out)");
}
