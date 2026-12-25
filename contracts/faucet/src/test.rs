use super::*;
use soroban_sdk::testutils::{Address as _, MockAuth, MockAuthInvoke};
use soroban_sdk::IntoVal;

#[test]
fn anyone_gets_a_thousand_and_nobody_else_can_mint() {
    let e = Env::default();
    let issuer = Address::generate(&e);
    let token = e.register_stellar_asset_contract_v2(issuer.clone()).address();
    let faucet = e.register(Faucet, (token.clone(),));
    let asset = token::StellarAssetClient::new(&e, &token);
    // The issuer hands the minting right to the faucet, once.
    let invoke =
        MockAuthInvoke { contract: &token, fn_name: "set_admin", args: (&faucet,).into_val(&e), sub_invokes: &[] };
    asset.mock_auths(&[MockAuth { address: &issuer, invoke: &invoke }]).set_admin(&faucet);

    // From here on nobody signs anything.
    e.set_auths(&[]);
    let to = Address::generate(&e);
    FaucetClient::new(&e, &faucet).drip(&to);
    FaucetClient::new(&e, &faucet).drip(&to);
    assert_eq!(token::Client::new(&e, &token).balance(&to), 2 * 1000 * 10_000_000);
    assert!(asset.try_mint(&to, &1).is_err());
    assert!(asset.try_set_admin(&to).is_err());
}
