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
    c: BonafideClient<'a>,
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
        let c = BonafideClient::new(&e, &e.register(Bonafide, (&token, &verifier, issuers(&e))));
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
            company_key: BytesN::from_array(e, &[1; 64]),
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
    let mut below = [0; 64];
    below[..32].copy_from_slice(&MODULUS);
    below[31] -= 1;
    assert!(try_open(&|t| t.company_key = BytesN::from_array(e, &below)).is_ok());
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

// ---- claims that wait ----

const BIG: u64 = 10_001;
const AMOUNT: i128 = BIG as i128 * CENT;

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

