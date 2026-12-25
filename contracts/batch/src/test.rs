use super::*;
use soroban_sdk::testutils::{Address as _, MockAuth, MockAuthInvoke};
use soroban_sdk::{token, vec, IntoVal};

#[test]
fn moves_only_the_signers_money_and_all_or_nothing() {
    let e = Env::default();
    let token = e.register_stellar_asset_contract_v2(Address::generate(&e)).address();
    let batch = e.register(Batch, ());
    let [ana, ben, shop] = [0; 3].map(|_| Address::generate(&e));
    let asset = token::StellarAssetClient::new(&e, &token);
    asset.mock_all_auths().mint(&ana, &100);
    asset.mock_all_auths().mint(&ben, &100);
    let balance = |who| token::Client::new(&e, &token).balance(who);
    let transfer = Symbol::new(&e, "transfer");
    let pay = |from: &Address, amount: i128| (token.clone(), transfer.clone(), (from, &shop, amount).into_val(&e));

    // Ana signs the batch and the payments in it.
    let run = |calls: Vec<(Address, Symbol, Vec<Val>)>, amounts: [i128; 2]| {
        let paid = amounts.map(|a| MockAuthInvoke {
            contract: &token,
            fn_name: "transfer",
            args: (&ana, &shop, a).into_val(&e),
            sub_invokes: &[],
        });
        let invoke = MockAuthInvoke {
            contract: &batch,
            fn_name: "run",
            args: (&ana, calls.clone()).into_val(&e),
            sub_invokes: &paid,
        };
        let auth = [MockAuth { address: &ana, invoke: &invoke }];
        BatchClient::new(&e, &batch).mock_auths(&auth).try_run(&ana, &calls).is_ok()
    };
    assert!(run(vec![&e, pay(&ana, 10), pay(&ana, 20)], [10, 20]));
    assert_eq!((balance(&ana), balance(&shop)), (70, 30));
    // The second payment is more than she has, so the first is undone too.
    assert!(!run(vec![&e, pay(&ana, 10), pay(&ana, 500)], [10, 500]));
    // Ben did not sign.
    assert!(!run(vec![&e, pay(&ana, 10), pay(&ben, 20)], [10, 20]));
    assert_eq!((balance(&ana), balance(&ben), balance(&shop)), (70, 100, 30));
}
