use super::*;

const PUBLIC: &[u8] = include_bytes!("../testdata/public_inputs");
const PROOF: &[u8] = include_bytes!("../testdata/proof");

const LUNCH: &[u8] = include_bytes!("../../../web/artifacts/lunch.vk");
const CARD: &[u8] = include_bytes!("../../../web/artifacts/card.vk");

fn check_with(key: &[u8], public: &[u8], proof: &[u8]) -> bool {
    let e = Env::default();
    e.cost_estimate().budget().reset_unlimited();
    let c = VerifierClient::new(&e, &e.register(Verifier, (Bytes::from_slice(&e, key),)));
    c.verify(&Bytes::from_slice(&e, public), &Bytes::from_slice(&e, proof))
}

fn check(public: &[u8], proof: &[u8]) -> bool {
    check_with(LUNCH, public, proof)
}

#[test]
fn accepts_the_honest_proof() {
    assert!(check(PUBLIC, PROOF));
}

#[test]
fn refuses_any_changed_public_value() {
    for field in 0..PUBLIC.len() / 32 {
        let mut public = [0u8; PUBLIC.len()];
        public.copy_from_slice(PUBLIC);
        public[32 * field + 31] ^= 1;
        assert!(!check(&public, PROOF), "public value {field}");
    }
}

#[test]
fn refuses_a_changed_proof() {
    let mut proof = [0u8; PROOF.len()];
    proof.copy_from_slice(PROOF);
    proof[PROOF.len() / 2] ^= 1;
    assert!(!check(PUBLIC, &proof));
}

#[test]
fn refuses_the_kind_of_proof_that_would_leak_the_receipt() {
    assert!(!check(PUBLIC, include_bytes!("../testdata/proof_not_hiding")));
}

#[test]
fn each_copy_accepts_its_own_circuit_only() {
    let (public, proof) = (include_bytes!("../testdata/card_public_inputs"), include_bytes!("../testdata/card_proof"));
    assert!(check_with(CARD, public, proof));
    assert!(!check_with(LUNCH, public, proof));
    assert!(!check_with(CARD, PUBLIC, PROOF));
}

#[test]
#[should_panic]
fn refuses_to_be_deployed_without_a_key() {
    check_with(&[0; 8], PUBLIC, PROOF);
}
