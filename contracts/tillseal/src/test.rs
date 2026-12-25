extern crate std;

use super::*;
use ed25519_dalek::{Signer, SigningKey};
use soroban_poseidon::poseidon2_hash;
use soroban_sdk::{
    crypto::BnScalar,
    symbol_short,
    testutils::{Address as _, AuthorizedFunction, Events as _, Ledger as _, MockAuth, MockAuthInvoke},
    token::{Client as Token, StellarAssetClient},
    vec, Event as _, IntoVal, Symbol, Val,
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

/// What `circuit/` computes for two inputs, 1 and 2.
const ONE_TWO: [u8; 32] = [
    0x03, 0x86, 0x82, 0xaa, 0x1c, 0xb5, 0xae, 0x4e, 0x0a, 0x3f, 0x13, 0xda, 0x43, 0x2a, 0x95, 0xc7, 0x7c, 0x5c, 0x11,
    0x1f, 0x6f, 0x03, 0x0f, 0xaf, 0x9c, 0xad, 0x64, 0x1c, 0xe1, 0xed, 0x73, 0x83,
];
/// The circuit's list root for the practice till in `testdata/till.der` (issuer 9) when it is the only one listed.
pub const ONE_TILL_ROOT: [u8; 32] = [
    0x1d, 0x70, 0x74, 0xcf, 0x1c, 0xca, 0x3e, 0x26, 0x42, 0x25, 0xb9, 0xbe, 0x6e, 0x5b, 0x2d, 0x41, 0x05, 0x07, 0x3f,
    0xf1, 0x4b, 0x28, 0x9e, 0x5d, 0x69, 0x9b, 0x77, 0xd7, 0x55, 0x44, 0x0b, 0xde,
];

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
/// The trip below is 23 to 27 December, so the pot closes at 00:00 on the 30th.
const CLOSES: u64 = XMAS_EVE + 6 * DAY;

fn issuers(e: &Env) -> Vec<Issuer> {
    let i = |code, n: &[u8; 512], exponent| Issuer { code, modulus: BytesN::from_array(e, n), exponent };
    vec![e, i(9, include_bytes!("../testdata/issuer.bin"), 65537), i(8, include_bytes!("../testdata/three.bin"), 3)]
}

fn bytes(e: &Env, b: &[u8]) -> Bytes {
    Bytes::from_slice(e, b)
}

fn key(seed: u8) -> SigningKey {
    SigningKey::from_bytes(&[seed; 32])
}

fn invite(e: &Env, k: &SigningKey) -> BytesN<32> {
    BytesN::from_array(e, &k.verifying_key().to_bytes())
}

struct World<'a> {
    e: Env,
    c: TillSealClient<'a>,
    token: Address,
    verifier: Address,
    company: Address,
    ana: Address,
    /// Pot 0: up to 100.00 a receipt, 250.00 a person, 1,000.00 in all. Ana has joined.
    pot: u32,
}

impl<'a> World<'a> {
    fn new() -> Self {
        let e = Env::default();
        e.mock_all_auths();
        e.ledger().set_timestamp(NOON);
        let token = e.register_stellar_asset_contract_v2(Address::generate(&e)).address();
        let verifier = e.register(fake::Fake, ());
        let c = TillSealClient::new(&e, &e.register(TillSeal, (&token, &verifier, issuers(&e))));
        c.add_till(&9, &bytes(&e, TILL));
        let (company, ana) = (Address::generate(&e), Address::generate(&e));
        StellarAssetClient::new(&e, &token).mint(&company, &(1_000_000 * CENT));
        let mut w = World { e, c, token, verifier, company, ana, pot: 0 };
        w.pot = w.c.open(&w.company, &w.terms());
        w.join(w.pot, &w.ana, 1);
        w.adds_up();
        w
    }

    fn terms(&self) -> Terms {
        let e = &self.e;
        Terms {
            first: 20261223,
            last: 20261227,
            per_receipt: 10_000 * CENT,
            per_person: 25_000 * CENT,
            budget: 100_000 * CENT,
            invites: vec![e, invite(e, &key(1)), invite(e, &key(2)), invite(e, &key(3))],
            also_refuses: vec![e],
            company_key: point(e, KEY_ONE),
        }
    }

    fn sign(&self, pot: u32, who: &Address, k: &SigningKey) -> BytesN<64> {
        let message: List<u8> = self.c.invitation(&pot, who).iter().collect();
        BytesN::from_array(&self.e, &k.sign(&message).to_bytes())
    }

    fn join(&self, pot: u32, who: &Address, seed: u8) {
        let k = key(seed);
        self.c.join(&pot, who, &invite(&self.e, &k), &self.sign(pot, who, &k));
    }

    fn receipt(&self, pot: u32, cents: u64, used: u8) -> Receipt {
        let e = &self.e;
        let (from, to) = self.c.window(&pot);
        let mut code = [used; 32];
        code[0] = 0;
        Receipt {
            cents,
            from,
            to,
            root: self.c.root(),
            used: BytesN::from_array(e, &code),
            sender: BytesN::from_array(e, &[2; 64]),
            copy: BytesN::from_array(e, &[3; 256]),
        }
    }

    fn submit(&self, pot: u32, who: &Address, r: &Receipt) -> Result<u32, Error> {
        flat(self.c.try_claim(&pot, who, r, &bytes(&self.e, b"ok")))
    }

    /// Ana claims from the first pot.
    fn claim(&self, cents: u64, used: u8) -> Result<u32, Error> {
        self.submit(self.pot, &self.ana, &self.receipt(self.pot, cents, used))
    }

    fn state(&self, number: u32) -> State {
        self.c.claimed(&self.pot, &number).state
    }

    fn has(&self, who: &Address) -> i128 {
        Token::new(&self.e, &self.token).balance(who)
    }

    /// The contract holds exactly what the pots still have plus what waiting claims set aside.
    fn adds_up(&self) {
        let mut owed = 0;
        let mut pot = 0;
        while let Ok(Ok(p)) = self.c.try_pot(&pot) {
            owed += p.left;
            for n in 0..self.c.claims(&pot) {
                let claim = self.c.claimed(&pot, &n);
                if claim.state == State::Waiting {
                    owed += claim.amount;
                }
            }
            pot += 1;
        }
        assert_eq!(self.has(&self.c.address), owed);
    }

    fn at(&self, time: u64) {
        self.e.ledger().set_timestamp(time);
    }
}

fn flat<T, C: std::fmt::Debug, I: std::fmt::Debug>(r: Result<Result<T, C>, Result<Error, I>>) -> Result<T, Error> {
    match r {
        Ok(Ok(v)) => Ok(v),
        Err(Ok(e)) => Err(e),
        Ok(Err(e)) => panic!("conversion: {e:?}"),
        Err(Err(e)) => panic!("host: {e:?}"),
    }
}

// ---- the till list ----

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
    assert_eq!(w.c.root(), BytesN::from_array(&w.e, &ONE_TILL_ROOT));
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
fn only_certified_tills_are_listed_and_only_once() {
    let w = World::new();
    let add = |issuer, der: &[u8]| flat(w.c.try_add_till(&issuer, &bytes(&w.e, der)));
    assert_eq!(add(9, TILL), Err(Error::TillAlreadyListed));
    assert_eq!(add(9, FAKE), Err(Error::NotFromTheIssuer));
    assert_eq!(add(8, TILL), Err(Error::NotFromTheIssuer), "another issuer's code");
    assert_eq!(add(7, TILL), Err(Error::NotFromTheIssuer), "a code nobody holds");
    assert_eq!(add(9, CAFE), Err(Error::NotFromTheIssuer));
    assert_eq!(add(9, UNMARKED), Err(Error::NotACertificate));
    assert_eq!(add(9, b"not a certificate"), Err(Error::NotACertificate));
    assert_eq!(add(9, &[0; 2049]), Err(Error::NotACertificate));
    assert_eq!(add(9, &[TILL, &[0]].concat()), Err(Error::NotACertificate));
    assert_eq!(w.c.tills(), 1);

    assert_eq!(add(8, CAFE), Ok(1));
    assert_eq!(w.c.tills(), 2);
    assert_ne!(w.c.root(), BytesN::from_array(&w.e, &ONE_TILL_ROOT));
    // A proof made before the cafe joined the list still counts.
    let mut r = w.receipt(w.pot, 100, 1);
    r.root = BytesN::from_array(&w.e, &ONE_TILL_ROOT);
    assert_eq!(w.submit(w.pot, &w.ana, &r), Ok(0));
}

#[test]
fn no_byte_of_a_certificate_can_change() {
    let w = World::new();
    for at in (0..CAFE.len()).step_by(23).chain(CAFE.len() - 4..CAFE.len()) {
        let mut bad = CAFE.to_vec();
        bad[at] ^= 1;
        assert!(w.c.try_add_till(&8, &bytes(&w.e, &bad)).is_err(), "byte {at}");
    }
    assert_eq!(w.c.tills(), 1);
}

#[test]
fn an_empty_list_accepts_nothing() {
    let w = World::new();
    let c = TillSealClient::new(&w.e, &w.e.register(TillSeal, (&w.token, &w.verifier, issuers(&w.e))));
    assert_eq!((c.tills(), c.root()), (0, BytesN::from_array(&w.e, &[0; 32])));
    let pot = c.open(&w.company, &w.terms());
    let k = key(1);
    let message: List<u8> = c.invitation(&pot, &w.ana).iter().collect();
    c.join(&pot, &w.ana, &invite(&w.e, &k), &BytesN::from_array(&w.e, &k.sign(&message).to_bytes()));
    let mut r = w.receipt(w.pot, 100, 1);
    r.root = c.root();
    assert_eq!(flat(c.try_claim(&pot, &w.ana, &r, &bytes(&w.e, b"ok"))), Err(Error::UnknownList));
}

#[test]
fn a_full_list_takes_no_more() {
    let w = World::new();
    // a million real tills would take too long: say the list already holds them
    w.e.as_contract(&w.c.address, || {
        let store = w.e.storage().persistent();
        let mut list: tree::Tree = store.get(&Key::Tree).unwrap();
        list.count = 1 << tree::DEPTH;
        store.set(&Key::Tree, &list);
    });
    assert_eq!(w.c.try_add_till(&8, &bytes(&w.e, CAFE)), Err(Ok(Error::ListFull)));
}

#[test]
fn tills_and_claims_are_announced() {
    let w = World::new();
    let (e, here) = (&w.e, &w.c.address);
    let index = w.c.add_till(&8, &bytes(e, CAFE));
    let listed = e.events().all().filter_by_contract(here);
    let added = TillAdded { index, leaf: w.c.leaf(&index), root: w.c.root() };
    assert_eq!(listed, [added.to_xdr(e, here)]);
    for (cents, used, state) in [(100, 1, State::Paid), (BIG, 2, State::Waiting)] {
        let number = w.claim(cents, used).unwrap();
        let events = e.events().all().filter_by_contract(here);
        let claimed = Claimed { pot: w.pot, who: w.ana.clone(), number, amount: cents as i128 * CENT, state };
        assert_eq!(events, [claimed.to_xdr(e, here)]);
    }
}

// ---- opening ----

#[test]
fn bad_terms_are_refused_and_move_no_money() {
    let w = World::new();
    let (e, before) = (&w.e, w.has(&w.company));
    let try_open = |change: &dyn Fn(&mut Terms)| {
        let mut t = w.terms();
        change(&mut t);
        flat(w.c.try_open(&w.company, &t))
    };
    let twenty_one: Vec<BytesN<32>> = {
        let mut v = vec![e];
        (0..21).for_each(|i| v.push_back(BytesN::from_array(e, &[i; 32])));
        v
    };
    let mut others = vec![e];
    (0..11).for_each(|_| others.push_back(Address::generate(e)));
    let high = |at: usize| {
        let mut k = [1; 64];
        k[at..at + 32].copy_from_slice(&MODULUS);
        BytesN::from_array(e, &k)
    };
    let bad: [&dyn Fn(&mut Terms); 20] = [
        &|t| (t.first, t.last) = (20261227, 20261226),
        &|t| (t.first, t.last) = (20261220, 20261223), // over
        &|t| t.first = 20261131,
        &|t| t.last = 20270229,
        &|t| t.last = 20261300,
        &|t| t.first = 20261200,
        &|t| t.first = 0,
        &|t| (t.first, t.last) = (20261223, 20270222), // 61 days
        &|t| t.per_receipt = 0,
        &|t| t.per_receipt = -1,
        &|t| t.per_person = t.per_receipt - 1,
        &|t| t.budget = 0,
        &|t| t.budget = -5,
        &|t| t.budget = i128::MIN,
        &|t| t.invites = vec![e],
        &|t| t.invites = twenty_one.clone(),
        &|t| t.invites.push_back(invite(e, &key(1))),
        &|t| t.also_refuses = others.clone(),
        &|t| t.company_key = high(0),
        &|t| t.company_key = high(32),
    ];
    for (i, change) in bad.iter().enumerate() {
        assert_eq!(try_open(change), Err(Error::BadTerms), "case {i}");
    }
    assert_eq!(w.has(&w.company), before);
    // Each limit itself is allowed.
    assert!(try_open(&|t| (t.first, t.last) = (20261223, 20270221)).is_ok(), "60 days");
    assert!(try_open(&|t| (t.first, t.last) = (20261220, 20261224)).is_ok(), "ends today");
    assert!(try_open(&|t| (t.first, t.last) = (20261224, 20261224)).is_ok(), "one day");
    assert!(try_open(&|t| t.per_receipt = t.per_person).is_ok());
    assert!(try_open(&|t| t.invites = twenty_one.slice(0..20)).is_ok());
    assert!(try_open(&|t| t.also_refuses = others.slice(0..10)).is_ok());
    w.adds_up();
}

#[test]
fn a_trip_cannot_end_more_than_a_year_ahead() {
    let w = World::new();
    let ending = |first, last| flat(w.c.try_open(&w.company, &Terms { first, last, ..w.terms() }));
    assert_eq!(ending(20271220, 20271225), Err(Error::BadTerms));
    assert_eq!(ending(20361223, 20361227), Err(Error::BadTerms));
    assert!(ending(20271220, 20271224).is_ok());
}

#[test]
fn a_key_that_would_let_anyone_read_the_copy_is_refused() {
    let w = World::new();
    let open = |key: [u8; 64]| {
        flat(w.c.try_open(&w.company, &Terms { company_key: BytesN::from_array(&w.e, &key), ..w.terms() }))
    };
    let good = point(&w.e, KEY_ONE).to_array();
    let mut off = good;
    off[63] ^= 1;
    let mut only_x = good;
    only_x[32..].fill(0);
    for key in [[0; 64], [1; 64], off, only_x] {
        assert_eq!(open(key), Err(Error::BadTerms));
    }
    assert!(open(good).is_ok());
    assert!(open(point(&w.e, KEY_TWO).to_array()).is_ok());
}

#[test]
fn a_company_without_the_money_opens_nothing() {
    let w = World::new();
    let poor = Address::generate(&w.e);
    assert!(w.c.try_open(&poor, &w.terms()).is_err());
    assert_eq!(flat(w.c.try_pot(&1)).err(), Some(Error::NoSuchPot));
    assert_eq!(w.c.open(&w.company, &w.terms()), 1);
}

// ---- joining ----

#[test]
fn an_invite_works_once_for_the_pot_and_person_it_was_signed_for() {
    let w = World::new();
    let e = &w.e;
    let other = w.c.open(&w.company, &w.terms());
    let (bob, thief) = (Address::generate(e), Address::generate(e));
    let join =
        |pot, who: &Address, seed, signature: &BytesN<64>| w.c.try_join(&pot, who, &invite(e, &key(seed)), signature);
    let refused = Err(Ok(Error::BadInvite));
    e.set_auths(&[]); // nobody needs to authorise a join

    // used already, by Ana
    assert_eq!(join(w.pot, &bob, 1, &w.sign(w.pot, &bob, &key(1))), refused);
    // Ana a second time, with an unused invite
    assert_eq!(join(w.pot, &w.ana, 2, &w.sign(w.pot, &w.ana, &key(2))), refused);
    // a key the company never listed
    assert_eq!(join(w.pot, &bob, 9, &w.sign(w.pot, &bob, &key(9))), refused);
    // a listed key, signed with another: the host's own error
    assert!(join(w.pot, &bob, 2, &w.sign(w.pot, &bob, &key(9))).is_err());
    // Bob's signature, taken by someone watching
    assert!(join(w.pot, &thief, 2, &w.sign(w.pot, &bob, &key(2))).is_err());
    // signed for the other pot
    assert!(join(w.pot, &bob, 2, &w.sign(other, &bob, &key(2))).is_err());
    assert_eq!((w.c.share(&w.pot, &bob), w.c.share(&w.pot, &thief)), (0, 0));

    assert!(join(w.pot, &bob, 2, &w.sign(w.pot, &bob, &key(2))).is_ok());
    assert_eq!(w.c.share(&w.pot, &bob), 25_000 * CENT);
    // the same key still works in the other pot, which lists it too
    assert!(join(other, &bob, 2, &w.sign(other, &bob, &key(2))).is_ok());
    assert_eq!(flat(w.c.try_join(&7, &bob, &invite(e, &key(3)), &w.sign(7, &bob, &key(3)))), Err(Error::NoSuchPot));
}

#[test]
fn who_is_a_hash_of_the_invitation_below_the_modulus() {
    let w = World::new();
    let message = w.c.invitation(&w.pot, &w.ana);
    let mut expected = w.e.crypto().sha256(&message).to_array();
    expected[0] = 0;
    assert_eq!(w.c.who(&w.pot, &w.ana), BytesN::from_array(&w.e, &expected));
    let mut built = w.c.address.clone().to_xdr(&w.e);
    built.extend_from_array(&[0, 0, 0, 0]);
    built.append(&w.ana.clone().to_xdr(&w.e));
    assert_eq!(message, built);
}

// ---- claiming ----

#[test]
fn the_verifier_sees_exactly_these_576_bytes() {
    let w = World::new();
    let e = &w.e;
    let mut t = w.terms();
    t.company_key = point(e, KEY_TWO);
    let pot = w.c.open(&w.company, &t);
    w.join(pot, &w.ana, 1);
    let mut r = w.receipt(pot, 0x0102, 6);
    r.sender = BytesN::from_array(e, &core::array::from_fn(|i| if i < 32 { 7 } else { 8 }));
    r.copy = BytesN::from_array(e, &core::array::from_fn(|i| 10 + (i / 32) as u8));
    w.submit(pot, &w.ana, &r).unwrap();
    let public: Bytes = e.as_contract(&w.verifier, || e.storage().instance().get(&symbol_short!("public")).unwrap());
    let seen: List<u8> = public.iter().collect();

    let number = |n: u64| [&[0; 24][..], &n.to_be_bytes()].concat();
    let mut want = [number(258), number(20261223_000000), number(20261224_235959)].concat();
    want.extend(w.c.who(&pot, &w.ana).to_array());
    want.extend(KEY_TWO[0]);
    want.extend(KEY_TWO[1]);
    want.extend(ONE_TILL_ROOT);
    want.push(0);
    want.extend([6; 31]);
    want.extend([7; 32]);
    want.extend([8; 32]);
    (10..18).for_each(|chunk| want.extend([chunk; 32]));
    assert_eq!(want.len(), 576);
    assert_eq!(seen, want);
}

#[test]
fn a_small_claim_is_paid_at_once() {
    let w = World::new();
    assert_eq!(w.claim(10_000, 1), Ok(0)); // exactly the per-receipt limit
    w.e.auths().iter().for_each(|(who, _)| assert_eq!(*who, w.ana));
    let c = w.c.claimed(&w.pot, &0);
    assert_eq!((c.who.clone(), c.amount, c.state, c.until), (w.ana.clone(), 10_000 * CENT, State::Paid, 0));
    assert_eq!(c.used, w.receipt(w.pot, 1, 1).used);
    assert_eq!((w.has(&w.ana), w.c.share(&w.pot, &w.ana)), (10_000 * CENT, 15_000 * CENT));
    assert_eq!(w.c.pot(&w.pot).left, 90_000 * CENT);
    w.adds_up();
}

#[test]
fn a_receipt_is_paid_once() {
    let w = World::new();
    let e = &w.e;
    w.claim(1_000, 1).unwrap();
    assert_eq!(w.claim(1_000, 1), Err(Error::AlreadyUsed));
    assert_eq!(w.claim(900, 1), Err(Error::AlreadyUsed), "the code counts, not the amount");

    // another person, and another pot of the same company
    let bob = Address::generate(e);
    w.join(w.pot, &bob, 2);
    assert_eq!(w.submit(w.pot, &bob, &w.receipt(w.pot, 1_000, 1)), Err(Error::AlreadyUsed));
    let second = w.c.open(&w.company, &w.terms());
    w.join(second, &bob, 2);
    assert_eq!(w.submit(second, &bob, &w.receipt(second, 1_000, 1)), Err(Error::AlreadyUsed));

    // another company that lists the first among others
    let (rival, stranger) = (Address::generate(e), Address::generate(e));
    for who in [&rival, &stranger] {
        StellarAssetClient::new(e, &w.token).mint(who, &(100_000 * CENT));
    }
    let mut t = w.terms();
    t.also_refuses = vec![e, stranger.clone(), w.company.clone()];
    let listing = w.c.open(&rival, &t);
    w.join(listing, &bob, 1);
    assert_eq!(w.submit(listing, &bob, &w.receipt(listing, 1_000, 1)), Err(Error::AlreadyUsed));

    // one that does not list it pays: a stranger must not be able to burn somebody's receipt
    let apart = w.c.open(&stranger, &w.terms());
    w.join(apart, &bob, 1);
    assert_eq!(w.submit(apart, &bob, &w.receipt(apart, 1_000, 1)), Ok(0));
    w.adds_up();
}

#[test]
fn a_receipt_has_no_second_name() {
    let w = World::new();
    let e = &w.e;
    // Put `value` in the k-th of the eleven numbers a claimer chooses.
    let with = |k: usize, value: &[u8; 32]| {
        let mut r = w.receipt(w.pot, 1, 100 + k as u8);
        match k {
            0 => r.used = BytesN::from_array(e, value),
            1 | 2 => {
                let mut b = r.sender.to_array();
                b[32 * (k - 1)..][..32].copy_from_slice(value);
                r.sender = BytesN::from_array(e, &b);
            }
            _ => {
                let mut b = r.copy.to_array();
                b[32 * (k - 3)..][..32].copy_from_slice(value);
                r.copy = BytesN::from_array(e, &b);
            }
        }
        w.submit(w.pot, &w.ana, &r)
    };
    let mut below = MODULUS;
    below[31] -= 1;
    for k in 0..11 {
        assert_eq!(with(k, &MODULUS), Err(Error::BadNumber), "number {k}");
        assert_eq!(with(k, &[0xff; 32]), Err(Error::BadNumber), "number {k}");
    }
    for k in 0..11 {
        assert!(with(k, &below).is_ok(), "number {k}"); // k = 0 uses up `below` as a code; the others have their own
    }

    // The cheat itself: the same receipt as used and as used + modulus, which the proof cannot tell apart.
    let mut r = w.receipt(w.pot, 1, 7);
    w.submit(w.pot, &w.ana, &r).unwrap();
    let mut again = r.used.to_array();
    let mut carry = 0;
    for i in (0..32).rev() {
        let sum = again[i] as u16 + MODULUS[i] as u16 + carry;
        (again[i], carry) = (sum as u8, sum >> 8);
    }
    assert_eq!(carry, 0);
    r.used = BytesN::from_array(e, &again);
    assert_eq!(w.submit(w.pot, &w.ana, &r), Err(Error::BadNumber));
    w.adds_up();
}

#[test]
fn claims_are_checked_in_the_order_given() {
    let w = World::new();
    let e = &w.e;
    let stranger = Address::generate(e);
    w.claim(1_000, 1).unwrap(); // code 1 is now used
    let mut t = w.terms();
    t.budget = 500 * CENT;
    let small = w.c.open(&w.company, &t);
    w.join(small, &w.ana, 1);
    let good = w.receipt(small, 100, 2);

    // Wrong in every way; then put right one at a time.
    let mut r = good.clone();
    r.from += 1;
    r.root = BytesN::from_array(e, &[9; 32]);
    r.sender = BytesN::from_array(e, &[0xff; 64]);
    r.used = w.receipt(small, 1, 1).used;
    r.cents = 30_000;
    let proof = bytes(e, b"no");
    let claim = |pot, who: &Address, r: &Receipt| flat(w.c.try_claim(&pot, who, r, &proof));
    assert_eq!(claim(9, &stranger, &r), Err(Error::NoSuchPot));
    assert_eq!(claim(small, &stranger, &r), Err(Error::NotJoined));
    assert_eq!(claim(small, &w.ana, &r), Err(Error::NotRecent));
    r.from = good.from;
    assert_eq!(claim(small, &w.ana, &r), Err(Error::UnknownList));
    r.root = good.root.clone();
    assert_eq!(claim(small, &w.ana, &r), Err(Error::BadNumber));
    r.sender = good.sender.clone();
    assert_eq!(claim(small, &w.ana, &r), Err(Error::AlreadyUsed));
    r.used = good.used.clone();
    assert_eq!(claim(small, &w.ana, &r), Err(Error::OverAllowance));
    r.cents = 600;
    assert_eq!(claim(small, &w.ana, &r), Err(Error::NotEnoughLeft));
    r.cents = 500;
    assert_eq!(claim(small, &w.ana, &r), Err(Error::BadProof));
    w.at(CLOSES);
    assert_eq!(claim(small, &stranger, &r), Err(Error::Closed));
    w.adds_up();
}

#[test]
fn the_dates_must_be_today_s_window() {
    let w = World::new();
    let r = w.receipt(w.pot, 100, 1);
    assert_eq!((r.from, r.to), (20261223_000000, 20261224_235959));
    for (from, to) in [(r.from - 1, r.to), (r.from + 1, r.to), (r.from, r.to - 1), (r.from, r.to + 1), (0, u64::MAX)] {
        let wrong = Receipt { from, to, ..r.clone() };
        assert_eq!(w.submit(w.pot, &w.ana, &wrong), Err(Error::NotRecent));
    }
    // two days on, yesterday's proof no longer fits
    w.at(NOON + 2 * DAY);
    assert_eq!(w.c.window(&w.pot), (20261224_000000, 20261226_235959));
    assert_eq!(w.submit(w.pot, &w.ana, &r), Err(Error::NotRecent));
    // the last moment a claim is taken: the end of the second day after the trip
    w.at(CLOSES - 1);
    assert_eq!(w.c.window(&w.pot), (20261227_000000, 20261227_235959));
    assert_eq!(w.claim(100, 2), Ok(0));
    w.at(CLOSES);
    assert_eq!(w.c.try_window(&w.pot), Err(Ok(Error::Closed)));
    assert_eq!(w.submit(w.pot, &w.ana, &r), Err(Error::Closed));
    // before the trip
    let mut t = w.terms();
    (t.first, t.last) = (20270110, 20270112);
    let later = w.c.open(&w.company, &t);
    assert_eq!(w.c.try_window(&later), Err(Ok(Error::NotRecent)));
    assert_eq!(w.c.try_window(&9), Err(Ok(Error::NoSuchPot)));
}

#[test]
fn only_those_who_joined_may_claim_and_only_for_themselves() {
    let w = World::new();
    let thief = Address::generate(&w.e);
    let r = w.receipt(w.pot, 100, 1);
    assert_eq!(w.submit(w.pot, &thief, &r), Err(Error::NotJoined));
    let second = w.c.open(&w.company, &w.terms());
    assert_eq!(w.submit(second, &w.ana, &r), Err(Error::NotJoined), "joined one pot is not joined all");
    // Ana's name without Ana
    let (e, proof) = (&w.e, bytes(&w.e, b"ok"));
    e.set_auths(&[]);
    assert!(w.c.try_claim(&w.pot, &w.ana, &r, &proof).is_err());
    let args: Vec<Val> = (w.pot, &w.ana, &r, &proof).into_val(e);
    let invoke = MockAuthInvoke { contract: &w.c.address, fn_name: "claim", args, sub_invokes: &[] };
    let auths = [MockAuth { address: &thief, invoke: &invoke }];
    let by_thief = w.c.mock_auths(&auths);
    assert!(by_thief.try_claim(&w.pot, &w.ana, &r, &proof).is_err());
    assert_eq!(w.c.claims(&w.pot), 0);
    let auths = [MockAuth { address: &w.ana, invoke: &invoke }];
    let by_ana = w.c.mock_auths(&auths);
    assert!(by_ana.try_claim(&w.pot, &w.ana, &r, &proof).is_ok());
}

#[test]
fn a_bad_proof_changes_nothing() {
    let w = World::new();
    let r = w.receipt(w.pot, 100, 1);
    for proof in [&b"no"[..], b"trap", b""] {
        let got = flat(w.c.try_claim(&w.pot, &w.ana, &r, &bytes(&w.e, proof)));
        assert_eq!(got, Err(Error::BadProof));
    }
    assert_eq!((w.c.claims(&w.pot), w.c.share(&w.pot, &w.ana), w.has(&w.ana)), (0, 25_000 * CENT, 0));
    assert_eq!(w.c.pot(&w.pot).left, 100_000 * CENT);
    assert_eq!(w.submit(w.pot, &w.ana, &r), Ok(0));
}

#[test]
fn nobody_gets_more_than_their_share() {
    let w = World::new();
    assert_eq!(w.claim(0, 1), Err(Error::OverAllowance));
    assert_eq!(w.claim(25_001, 1), Err(Error::OverAllowance));
    assert_eq!(w.claim(u64::MAX, 1), Err(Error::OverAllowance));
    w.claim(10_000, 1).unwrap();
    w.claim(10_001, 2).unwrap(); // waiting money counts too
    assert_eq!(w.claim(5_000, 3), Err(Error::OverAllowance));
    w.claim(4_999, 3).unwrap();
    assert_eq!(w.c.share(&w.pot, &w.ana), 0);
    assert_eq!(w.claim(1, 4), Err(Error::OverAllowance));
    // a share of nothing is still joined: the same address cannot join again for a new one
    let k = key(2);
    let again = w.c.try_join(&w.pot, &w.ana, &invite(&w.e, &k), &w.sign(w.pot, &w.ana, &k));
    assert_eq!(again, Err(Ok(Error::BadInvite)));
    w.adds_up();
}

#[test]
fn nobody_gets_more_than_the_pot_holds() {
    let w = World::new();
    let mut t = w.terms();
    t.budget = 150 * CENT;
    let pot = w.c.open(&w.company, &t);
    let bob = Address::generate(&w.e);
    w.join(pot, &w.ana, 1);
    w.join(pot, &bob, 2);
    w.submit(pot, &w.ana, &w.receipt(pot, 100, 1)).unwrap();
    assert_eq!(w.submit(pot, &bob, &w.receipt(pot, 51, 2)), Err(Error::NotEnoughLeft));
    assert_eq!(w.submit(pot, &bob, &w.receipt(pot, 50, 2)), Ok(1));
    assert_eq!(w.submit(pot, &bob, &w.receipt(pot, 1, 3)), Err(Error::NotEnoughLeft));
    assert_eq!(w.c.pot(&pot).left, 0);
    w.adds_up();
}

// ---- claims that wait ----

const BIG: u64 = 10_001;
const AMOUNT: i128 = BIG as i128 * CENT;

#[test]
fn over_the_limit_waits_for_the_company() {
    let w = World::new();
    assert_eq!(w.claim(BIG, 1), Ok(0));
    let c = w.c.claimed(&w.pot, &0);
    assert_eq!((c.state, c.amount, c.until), (State::Waiting, AMOUNT, NOON + 7 * DAY));
    assert_eq!((w.has(&w.ana), w.c.pot(&w.pot).left), (0, 100_000 * CENT - AMOUNT));
    assert_eq!(w.claim(BIG, 1), Err(Error::AlreadyUsed), "waiting already counts as used");
    assert_eq!(w.c.try_expire(&w.pot, &0), Err(Ok(Error::StillOpen)));
    w.adds_up();
}

/// Once answered, no second answer of any kind, at any time.
fn settled(w: &World, state: State) {
    let before = (w.has(&w.ana), w.c.pot(&w.pot).left, w.c.share(&w.pot, &w.ana));
    for time in [NOON, NOON + 7 * DAY, NOON + 30 * DAY] {
        w.at(time);
        assert_eq!(w.c.try_approve(&w.pot, &0), Err(Ok(Error::NothingWaiting)));
        assert_eq!(w.c.try_refuse(&w.pot, &0), Err(Ok(Error::NothingWaiting)));
        assert_eq!(w.c.try_expire(&w.pot, &0), Err(Ok(Error::NothingWaiting)));
    }
    assert_eq!(w.state(0), state);
    assert_eq!((w.has(&w.ana), w.c.pot(&w.pot).left, w.c.share(&w.pot, &w.ana)), before);
    w.adds_up();
}

#[test]
fn approved_is_paid_up_to_the_last_second_and_stays_paid() {
    let w = World::new();
    w.claim(BIG, 1).unwrap();
    w.at(NOON + 7 * DAY - 1);
    assert_eq!(w.c.try_expire(&w.pot, &0), Err(Ok(Error::StillOpen)));
    w.c.approve(&w.pot, &0);
    assert_eq!(w.has(&w.ana), AMOUNT);
    settled(&w, State::Paid);
}

#[test]
fn too_late_to_approve_but_not_to_refuse() {
    let w = World::new();
    w.claim(BIG, 1).unwrap();
    w.at(NOON + 7 * DAY);
    assert_eq!(w.c.try_approve(&w.pot, &0), Err(Ok(Error::TooLate)));
    w.adds_up();
    w.c.refuse(&w.pot, &0);
    settled(&w, State::Returned);
    assert_eq!((w.has(&w.ana), w.c.share(&w.pot, &w.ana)), (0, 25_000 * CENT));
}

#[test]
fn refused_and_expired_claims_give_the_money_and_the_receipt_back() {
    for expire in [false, true] {
        let w = World::new();
        w.claim(BIG, 1).unwrap();
        if expire {
            w.at(NOON + 7 * DAY); // the pot has closed by now; waiting claims can still be answered
            w.e.set_auths(&[]); // anyone may
            w.c.expire(&w.pot, &0);
            w.e.mock_all_auths();
            w.at(NOON);
        } else {
            w.c.refuse(&w.pot, &0);
        }
        assert_eq!((w.c.pot(&w.pot).left, w.c.share(&w.pot, &w.ana)), (100_000 * CENT, 25_000 * CENT));
        assert_eq!(w.has(&w.ana), 0);
        settled(&w, State::Returned);
        // the same receipt may be claimed again, and is then used again
        w.at(NOON);
        assert_eq!(w.claim(BIG, 1), Ok(1));
        assert_eq!(w.claim(BIG, 1), Err(Error::AlreadyUsed));
        assert_eq!(w.state(0), State::Returned, "the old claim cannot be answered for the new one");
        assert_eq!(w.c.try_refuse(&w.pot, &0), Err(Ok(Error::NothingWaiting)));
        w.adds_up();
    }
}

#[test]
fn there_is_nothing_waiting_where_nothing_was_claimed() {
    let w = World::new();
    w.claim(100, 1).unwrap(); // paid at once
    for number in [0, 1, u32::MAX] {
        assert_eq!(w.c.try_approve(&w.pot, &number), Err(Ok(Error::NothingWaiting)));
        assert_eq!(w.c.try_refuse(&w.pot, &number), Err(Ok(Error::NothingWaiting)));
        assert_eq!(w.c.try_expire(&w.pot, &number), Err(Ok(Error::NothingWaiting)));
    }
    assert_eq!(w.c.try_approve(&9, &0), Err(Ok(Error::NoSuchPot)));
    assert_eq!(flat(w.c.try_claimed(&w.pot, &1)).err(), Some(Error::NothingWaiting));
    assert_eq!(flat(w.c.try_claimed(&9, &0)).err(), Some(Error::NoSuchPot));
    w.adds_up();
}

#[test]
fn only_the_company_approves_refuses_and_closes() {
    let w = World::new();
    w.claim(BIG, 1).unwrap();
    let e = &w.e;
    e.set_auths(&[]);
    assert!(w.c.try_approve(&w.pot, &0).is_err());
    assert!(w.c.try_refuse(&w.pot, &0).is_err());
    assert!(w.c.try_open(&w.company, &w.terms()).is_err());
    // the claimer and a stranger, each signing for themselves
    for who in [w.ana.clone(), Address::generate(e)] {
        for name in ["approve", "refuse", "close"] {
            w.at(if name == "close" { CLOSES } else { NOON });
            let args: Vec<Val> = if name == "close" { (w.pot,).into_val(e) } else { (w.pot, 0u32).into_val(e) };
            let invoke = MockAuthInvoke { contract: &w.c.address, fn_name: name, args, sub_invokes: &[] };
            let auths = [MockAuth { address: &who, invoke: &invoke }];
            let as_them = w.c.mock_auths(&auths);
            match name {
                "approve" => assert!(as_them.try_approve(&w.pot, &0).is_err()),
                "refuse" => assert!(as_them.try_refuse(&w.pot, &0).is_err()),
                _ => assert!(as_them.try_close(&w.pot).is_err()),
            }
        }
    }
    assert_eq!((w.state(0), w.has(&w.ana), w.c.pot(&w.pot).left), (State::Waiting, 0, 100_000 * CENT - AMOUNT));
    w.adds_up();

    // and each records that it was the company that signed
    let signed_by_company = |name: &str| {
        let auths = w.e.auths();
        assert_eq!(auths.len(), 1, "{name}");
        let (who, tree) = &auths[0];
        assert_eq!(*who, w.company, "{name}");
        let AuthorizedFunction::Contract((contract, function, _)) = &tree.function else { panic!("{name}") };
        assert_eq!((contract, function), (&w.c.address, &Symbol::new(&w.e, name)));
        tree.sub_invocations.len()
    };
    e.mock_all_auths();
    w.at(NOON);
    w.c.approve(&w.pot, &0);
    assert_eq!(signed_by_company("approve"), 0);
    w.claim(BIG, 2).unwrap();
    w.c.refuse(&w.pot, &1);
    assert_eq!(signed_by_company("refuse"), 0);
    w.c.open(&w.company, &w.terms());
    assert_eq!(signed_by_company("open"), 1, "the budget transfer is signed with it");
    w.at(CLOSES);
    w.c.close(&w.pot);
    assert_eq!(signed_by_company("close"), 0);
}

#[test]
fn closing_returns_what_is_left_once_the_pot_has_closed() {
    let w = World::new();
    w.claim(100, 1).unwrap();
    let before = w.has(&w.company);
    w.at(CLOSES - 1);
    assert_eq!(w.c.try_close(&w.pot), Err(Ok(Error::StillOpen)));
    w.at(CLOSES);
    assert_eq!(w.c.close(&w.pot), 99_900 * CENT);
    assert_eq!(w.has(&w.company), before + 99_900 * CENT);
    assert_eq!(w.c.pot(&w.pot).left, 0);
    assert_eq!(w.c.close(&w.pot), 0);
    assert_eq!(w.has(&w.company), before + 99_900 * CENT);
    assert_eq!(w.c.try_close(&9), Err(Ok(Error::NoSuchPot)));
    w.adds_up();
}

#[test]
fn closing_leaves_waiting_money_until_it_is_answered() {
    let w = World::new();
    w.at(CLOSES - DAY);
    w.claim(BIG, 1).unwrap(); // to be approved
    w.claim(10_500, 2).unwrap(); // to be refused
    let other = w.c.open(&w.company, &{
        let mut t = w.terms();
        t.last = 20261229;
        t
    });
    w.at(CLOSES);
    let before = w.has(&w.company);
    assert_eq!(w.c.close(&w.pot), 100_000 * CENT - AMOUNT - 10_500 * CENT);
    w.adds_up();
    w.c.approve(&w.pot, &0);
    assert_eq!(w.has(&w.ana), AMOUNT);
    w.adds_up();
    w.c.refuse(&w.pot, &1);
    assert_eq!(w.c.pot(&w.pot).left, 10_500 * CENT);
    w.adds_up();
    assert_eq!(w.c.close(&w.pot), 10_500 * CENT);
    assert_eq!(w.has(&w.company), before + 100_000 * CENT - AMOUNT);
    // the other pot's money was never touched
    assert_eq!((w.c.pot(&other).left, w.has(&w.c.address)), (100_000 * CENT, 100_000 * CENT));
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
        let times = |(a, b): (u64, u64)| (a * 1_000_000, b * 1_000_000 + 235_959);
        w.at(turn - 1);
        assert_eq!(w.c.window(&pot), times(before));
        w.at(turn);
        assert_eq!(w.c.window(&pot), times(after));
        assert_eq!(w.c.pot(&pot).closes, closes);
    }
}

// ---- what it costs on chain ----

/// Passes the claim's proof on to the real verifier, with the public values that proof was made for, so that one
/// measured transaction holds both the claim and a real proof check.
mod forward {
    use soroban_sdk::{contract, contractimpl, symbol_short, vec, Address, Bytes, Env, IntoVal, Symbol};

    #[contract]
    pub struct Forward;

    #[contractimpl]
    impl Forward {
        pub fn __constructor(e: Env, real: Address) {
            e.storage().instance().set(&symbol_short!("real"), &real);
        }
        pub fn verify(e: Env, _public: Bytes, proof: Bytes) -> bool {
            let real: Address = e.storage().instance().get(&symbol_short!("real")).unwrap();
            let public = Bytes::from_slice(&e, include_bytes!("../../verifier/testdata/public_inputs"));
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
    let real = e.register(wasm("verifier").as_slice(), ());
    let verifier = e.register(forward::Forward, (&real,));
    let contract = wasm("tillseal");
    std::println!("tillseal.wasm: {} bytes", contract.len());
    let c = TillSealClient::new(&e, &e.register(contract.as_slice(), (&token, &verifier, issuers(&e))));
    c.add_till(&9, &bytes(&e, TILL));
    show("add_till, first, exponent 65537");
    c.add_till(&8, &bytes(&e, CAFE));
    show("add_till, second, exponent 3");

    // the largest pot the rules allow
    let company = Address::generate(&e);
    StellarAssetClient::new(&e, &token).mint(&company, &(100_000 * CENT));
    let mut invites = vec![&e];
    (1..=20).for_each(|i| invites.push_back(invite(&e, &key(i))));
    let mut also_refuses = vec![&e];
    (0..10).for_each(|_| also_refuses.push_back(Address::generate(&e)));
    let pot = c.open(
        &company,
        &Terms {
            first: 20261223,
            last: 20261227,
            per_receipt: 100 * CENT,
            per_person: 1_000 * CENT,
            budget: 100_000 * CENT,
            invites,
            also_refuses,
            company_key: BytesN::from_array(&e, &[1; 64]),
        },
    );
    show("open");
    let ana = Address::generate(&e);
    let message: List<u8> = c.invitation(&pot, &ana).iter().collect();
    c.join(&pot, &ana, &invite(&e, &key(1)), &BytesN::from_array(&e, &key(1).sign(&message).to_bytes()));
    show("join");

    let proof = bytes(&e, include_bytes!("../../verifier/testdata/proof"));
    let (from, to) = c.window(&pot);
    for (cents, used, what) in [(100, 1, "claim, paid"), (101, 2, "claim, waiting")] {
        let r = Receipt {
            cents,
            from,
            to,
            root: c.root(),
            used: BytesN::from_array(&e, &[used; 32]),
            sender: BytesN::from_array(&e, &[2; 64]),
            copy: BytesN::from_array(&e, &[3; 256]),
        };
        c.claim(&pot, &ana, &r, &proof);
        show(what);
    }
    c.approve(&pot, &1);
    show("approve");
}

/// A company this one refuses may pay the receipt while it waits here, so the yes has to look again.
#[test]
fn approving_looks_again_at_the_companies_it_refuses() {
    let w = World::new();
    let other = Address::generate(&w.e);
    StellarAssetClient::new(&w.e, &w.token).mint(&other, &(1_000_000 * CENT));
    let mut mine = w.terms();
    mine.also_refuses = vec![&w.e, other.clone(), w.company.clone()];
    let here = w.c.open(&w.company, &mine);
    let mut theirs = w.terms();
    theirs.per_receipt = theirs.per_person;
    let there = w.c.open(&other, &theirs);
    w.join(here, &w.ana, 1);
    w.join(there, &w.ana, 1);
    let over = 11_000; // above what is paid at once, and two still fit in one person's share
    let waiting = w.submit(here, &w.ana, &w.receipt(here, over, 7)).unwrap();
    let alone = w.submit(here, &w.ana, &w.receipt(here, over, 8)).unwrap();
    w.submit(there, &w.ana, &w.receipt(there, over, 7)).unwrap();
    assert_eq!(flat(w.c.try_approve(&here, &waiting)), Err(Error::AlreadyUsed));
    assert_eq!(w.has(&w.ana), over as i128 * CENT);
    w.c.refuse(&here, &waiting); // the money can still go back
    w.c.approve(&here, &alone); // a company that lists itself can still say yes
    assert_eq!(w.has(&w.ana), 2 * over as i128 * CENT);
}

/// Random claims, answers, closes and jumps in time: the contract always holds exactly what it owes.
#[test]
fn walk_the_money_always_adds_up() {
    let mut seen = [0u32; 6]; // paid at once, left waiting, approved, returned (refused), returned (expired), closed
    for seed in 1u64..=40 {
        let w = World::new();
        w.e.cost_estimate().budget().reset_unlimited();
        let mut x = seed.wrapping_mul(0x9e3779b97f4a7c15);
        let mut now = NOON;
        for step in 0..100u64 {
            w.e.cost_estimate().budget().reset_unlimited();
            x ^= x << 13;
            x ^= x >> 7;
            x ^= x << 17;
            let n = w.c.claims(&w.pot);
            let pick = if n == 0 { 0 } else { (x >> 8) as u32 % n };
            match x % 6 {
                0 => {
                    if matches!(w.c.try_window(&w.pot), Ok(Ok(_))) {
                        if let Ok(number) = w.claim(1 + (x >> 16) % 20_000, (step % 7) as u8 + 1) {
                            seen[(w.state(number) == State::Waiting) as usize] += 1;
                        }
                    }
                }
                1 => seen[2] += matches!(w.c.try_approve(&w.pot, &pick), Ok(Ok(()))) as u32,
                2 => seen[3] += matches!(w.c.try_refuse(&w.pot, &pick), Ok(Ok(()))) as u32,
                3 => seen[4] += matches!(w.c.try_expire(&w.pot, &pick), Ok(Ok(()))) as u32,
                4 => seen[5] += matches!(w.c.try_close(&w.pot), Ok(Ok(v)) if v > 0) as u32,
                _ => {
                    now += (x >> 24) % (2 * DAY);
                    w.at(now);
                }
            }
            w.adds_up();
            let p = w.c.pot(&w.pot);
            let mut taken = 0;
            for i in 0..w.c.claims(&w.pot) {
                let claim = w.c.claimed(&w.pot, &i);
                if claim.state != State::Returned {
                    taken += claim.amount;
                }
            }
            assert_eq!(w.c.share(&w.pot, &w.ana), p.terms.per_person - taken, "seed {seed} step {step}");
        }
    }
    std::println!("paid, waiting, approved, refused, expired, closed: {seen:?}");
    assert!(seen.iter().all(|&n| n > 0), "a path was never reached: {seen:?}");
}
