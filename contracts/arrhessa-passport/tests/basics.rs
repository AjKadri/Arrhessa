//! Passport basics: create (checked against the owner's ME ID), deposit, set_caps,
//! set_allowed, revoke, withdraw, and the three queries.

mod common;

use arrhessa_passport::msg::{
    ConfigResponse, ExecuteMsg, PassportByDidResponse, PayeeAllowance, QueryMsg, Status, Target,
    VerifyResponse,
};
use common::*;
use cosmwasm_std::{coins, Binary, Uint128, Uint64};
use cw_multi_test::Executor;

fn id(n: u64) -> Uint64 {
    Uint64::new(n)
}

fn create_with(s: &Suite, f: impl FnOnce(&mut ExecuteMsg)) -> ExecuteMsg {
    let mut m = s.standard_create();
    f(&mut m);
    m
}

#[test]
fn create_passport_reads_the_owner_me_id() {
    let mut s = Suite::new();
    let ada = s.ada.clone();
    let msg = s.standard_create();
    let res = s.exec(&ada, &msg, 300_000_000).unwrap();
    assert_eq!(
        custom_events(&res),
        vec![(
            "passport_created".to_string(),
            vec![
                ("passport_id".to_string(), "1".to_string()),
                ("owner".to_string(), ada.to_string()),
                ("owner_did".to_string(), ADA_DID.to_string()),
                ("kyc_level".to_string(), "1".to_string()),
                ("budget".to_string(), "100000000".to_string()),
                ("bond".to_string(), "200000000".to_string()),
            ]
        )]
    );
    // The older `wasm` attributes stay for readers that use them.
    assert_eq!(attr(&res, "wasm", "passport_id"), "1");
    assert_eq!(attr(&res, "wasm", "owner_did"), ADA_DID);

    let p = s.passport(1);
    assert_eq!(p.passport_id, id(1));
    assert_eq!(p.owner, ada.to_string());
    assert_eq!(p.owner_did, ADA_DID);
    assert_eq!(p.kyc_level, "1");
    assert_eq!(p.status, Status::Active);
    assert_eq!(p.budget_remaining, Uint128::new(100_000_000));
    assert_eq!(p.bond, Uint128::new(200_000_000));
    assert_eq!(p.per_call_cap, Uint128::new(1_000_000));
    assert_eq!(p.daily_cap, Uint128::new(50_000_000));
    assert_eq!(p.spent_today, Uint128::zero());
    assert_eq!(p.strikes, 0);
    assert_eq!(p.allowed.len(), 2);
    assert_eq!(s.balance(&s.contract.clone()), 300_000_000);
    assert_eq!(s.balance(&ada), 700_000_000);

    // Ids count up, and one owner can hold several passports.
    let msg = s.standard_create();
    let res = s.exec(&ada, &msg, 300_000_000).unwrap();
    assert_eq!(attr(&res, "wasm", "passport_id"), "2");
}

#[test]
fn passport_json_matches_the_spec_fields() {
    let mut s = Suite::new();
    s.create_standard();
    let raw: serde_json::Value = s
        .app
        .wrap()
        .query_wasm_smart(&s.contract, &QueryMsg::Passport { passport_id: id(1) })
        .unwrap();
    let mut keys: Vec<&str> = raw
        .as_object()
        .unwrap()
        .keys()
        .map(|k| k.as_str())
        .collect();
    keys.sort();
    let mut want = vec![
        "passport_id",
        "owner",
        "owner_did",
        "kyc_level",
        "agent_pubkey",
        "status",
        "budget_remaining",
        "bond",
        "per_call_cap",
        "daily_cap",
        "spent_today",
        "allowed",
        "strikes",
    ];
    want.sort();
    assert_eq!(keys, want);
    // u64 and u128 are decimal strings, strikes is an integer, the key is base64.
    assert_eq!(raw["passport_id"], "1");
    assert_eq!(raw["budget_remaining"], "100000000");
    assert_eq!(raw["status"], "active");
    assert_eq!(raw["strikes"], 0);
    assert_eq!(raw["agent_pubkey"], Suite::pubkey().to_base64());
    assert_eq!(raw["allowed"][0]["allowance"], "5000000");
}

#[test]
fn create_message_in_spec_json_parses() {
    // The create_passport step of spec/scenarios.json, with real addresses filled in.
    let s = Suite::new();
    let json = format!(
        r#"{{"create_passport":{{"agent_pubkey":"{}","budget":"100000000","bond":"200000000","per_call_cap":"1000000","daily_cap":"50000000","allowed":[{{"payee":"{}","allowance":"5000000"}},{{"payee":"{}","allowance":"5000000"}}]}}}}"#,
        Suite::pubkey().to_base64(),
        s.summarise,
        s.translate
    );
    let parsed: ExecuteMsg = serde_json::from_str(&json).unwrap();
    assert_eq!(parsed, s.standard_create());
    for m in [
        r#"{"revoke":{"passport_id":"1"}}"#,
        r#"{"withdraw":{"passport_id":"1"}}"#,
        r#"{"deposit":{"passport_id":"1","target":"bond"}}"#,
        r#"{"set_caps":{"passport_id":"1","per_call_cap":"1","daily_cap":"2"}}"#,
        r#"{"set_allowed":{"passport_id":"1","allowed":[]}}"#,
    ] {
        serde_json::from_str::<ExecuteMsg>(m).unwrap();
    }
}

#[test]
fn create_refuses_without_a_usable_me_id() {
    let mut s = Suite::new();
    let msg = s.standard_create();
    let (stranger, inactive) = (s.stranger.clone(), s.inactive.clone());
    let e = err_text(s.exec(&stranger, &msg, 300_000_000).unwrap_err());
    assert!(
        e.contains("no usable ME ID") && e.contains("code: 111"),
        "{e}"
    );
    let e = err_text(s.exec(&inactive, &msg, 300_000_000).unwrap_err());
    assert!(e.contains("not active"), "{e}");
    // Nothing moved.
    assert_eq!(s.balance(&stranger), 1_000_000_000);
    assert_eq!(s.balance(&s.contract.clone()), 0);
}

#[test]
fn min_kyc_level_is_a_deploy_setting() {
    // Default: any active ME ID, even KYC level 0.
    let mut s = Suite::new();
    let msg = s.standard_create();
    let unverified = s.unverified.clone();
    s.exec(&unverified, &msg, 300_000_000).unwrap();

    let mut s = Suite::with_min_kyc(Some(2));
    let msg = s.standard_create();
    let (ada, bob) = (s.ada.clone(), s.bob.clone());
    let e = err_text(s.exec(&ada, &msg, 300_000_000).unwrap_err());
    assert!(e.contains("KYC level 1") && e.contains("at least 2"), "{e}");
    s.exec(&bob, &msg, 300_000_000).unwrap();
    let c: ConfigResponse = s
        .app
        .wrap()
        .query_wasm_smart(&s.contract, &QueryMsg::Config {})
        .unwrap();
    assert_eq!(
        (c.min_kyc_level, c.grace_seconds, c.freeze_at_strikes),
        (2, 600, 3)
    );
}

#[test]
fn create_checks_funds_key_caps_and_payees() {
    let mut s = Suite::new();
    let ada = s.ada.clone();
    let fails = |s: &mut Suite, msg: ExecuteMsg, funds: Vec<cosmwasm_std::Coin>, want: &str| {
        let e = s
            .app
            .execute_contract(ada.clone(), s.contract.clone(), &msg, &funds)
            .unwrap_err();
        let e = err_text(e);
        assert!(e.contains(want), "wanted {want:?}, got {e:?}");
    };
    let std = s.standard_create();
    fails(
        &mut s,
        std.clone(),
        coins(299_999_999, DENOM),
        "do not equal budget + bond",
    );
    fails(&mut s, std.clone(), vec![], "do not equal budget + bond");
    fails(
        &mut s,
        std.clone(),
        coins(300_000_000, "uatom"),
        "exactly one coin",
    );

    let zero = create_with(&s, |m| {
        if let ExecuteMsg::CreatePassport { budget, bond, .. } = m {
            *budget = Uint128::zero();
            *bond = Uint128::zero();
        }
    });
    fails(&mut s, zero, vec![], "more than zero");

    let mut off_curve = vec![0xff; 33];
    off_curve[0] = 0x02; // x >= p: no point on the curve
    for bad in [vec![0x04; 33], vec![0x02; 32], vec![0x02; 65], off_curve] {
        let m = create_with(&s, |m| {
            if let ExecuteMsg::CreatePassport { agent_pubkey, .. } = m {
                *agent_pubkey = Binary::from(bad.clone());
            }
        });
        fails(&mut s, m, coins(300_000_000, DENOM), "33-byte compressed");
    }

    let m = create_with(&s, |m| {
        if let ExecuteMsg::CreatePassport { per_call_cap, .. } = m {
            *per_call_cap = Uint128::zero();
        }
    });
    fails(
        &mut s,
        m,
        coins(300_000_000, DENOM),
        "per_call_cap must be more than zero",
    );
    let m = create_with(&s, |m| {
        if let ExecuteMsg::CreatePassport { daily_cap, .. } = m {
            *daily_cap = Uint128::new(999_999);
        }
    });
    fails(
        &mut s,
        m,
        coins(300_000_000, DENOM),
        "daily_cap must be at least",
    );

    let summarise = s.summarise.to_string();
    let m = create_with(&s, |m| {
        if let ExecuteMsg::CreatePassport { allowed, .. } = m {
            allowed[1].payee = summarise.clone();
        }
    });
    fails(&mut s, m, coins(300_000_000, DENOM), "listed twice");
    let m = create_with(&s, |m| {
        if let ExecuteMsg::CreatePassport { allowed, .. } = m {
            allowed[0].payee = "summarise".into();
        }
    });
    // Not a bech32 address: the test chain's address check says "Invalid input".
    fails(&mut s, m, coins(300_000_000, DENOM), "Invalid input");
    let m = create_with(&s, |m| {
        if let ExecuteMsg::CreatePassport { allowed, .. } = m {
            allowed[0].allowance = Uint128::zero();
        }
    });
    fails(&mut s, m, coins(300_000_000, DENOM), "zero allowance");
    let api_addrs: Vec<String> = (0..33)
        .map(|i| s.app.api().addr_make(&format!("api{i}")).to_string())
        .collect();
    let m = create_with(&s, |m| {
        if let ExecuteMsg::CreatePassport { allowed, .. } = m {
            *allowed = api_addrs
                .iter()
                .map(|p| PayeeAllowance {
                    payee: p.clone(),
                    allowance: Uint128::one(),
                })
                .collect();
        }
    });
    fails(&mut s, m, coins(300_000_000, DENOM), "at most 32 payees");

    assert_eq!(s.balance(&s.contract.clone()), 0);
}

#[test]
fn anyone_can_top_up_an_active_passport() {
    let mut s = Suite::new();
    let pid = s.create_standard();
    let bob = s.bob.clone();
    let res = s
        .exec(
            &bob,
            &ExecuteMsg::Deposit {
                passport_id: id(pid),
                target: Target::Budget,
            },
            5,
        )
        .unwrap();
    assert!(custom_events(&res).is_empty());
    s.exec(
        &bob,
        &ExecuteMsg::Deposit {
            passport_id: id(pid),
            target: Target::Bond,
        },
        7,
    )
    .unwrap();
    let p = s.passport(pid);
    assert_eq!(p.budget_remaining, Uint128::new(100_000_005));
    assert_eq!(p.bond, Uint128::new(200_000_007));
    assert_eq!(s.balance(&s.contract.clone()), 300_000_012);

    let e = s
        .exec(
            &bob,
            &ExecuteMsg::Deposit {
                passport_id: id(pid),
                target: Target::Bond,
            },
            0,
        )
        .unwrap_err();
    assert!(err_text(e).contains("exactly one coin"));
    let e = s
        .exec(
            &bob,
            &ExecuteMsg::Deposit {
                passport_id: id(9),
                target: Target::Bond,
            },
            1,
        )
        .unwrap_err();
    assert!(err_text(e).contains("passport 9 not found"));

    let ada = s.ada.clone();
    s.exec(
        &ada,
        &ExecuteMsg::Revoke {
            passport_id: id(pid),
        },
        0,
    )
    .unwrap();
    let e = s
        .exec(
            &bob,
            &ExecuteMsg::Deposit {
                passport_id: id(pid),
                target: Target::Budget,
            },
            1,
        )
        .unwrap_err();
    assert!(err_text(e).contains("revoked"));
}

#[test]
fn only_the_owner_sets_caps_and_payees() {
    let mut s = Suite::new();
    let pid = s.create_standard();
    let (ada, bob) = (s.ada.clone(), s.bob.clone());
    let caps = ExecuteMsg::SetCaps {
        passport_id: id(pid),
        per_call_cap: Uint128::new(2_000_000),
        daily_cap: Uint128::new(10_000_000),
    };
    assert!(err_text(s.exec(&bob, &caps, 0).unwrap_err()).contains("only the passport's owner"));
    s.exec(&ada, &caps, 0).unwrap();
    let p = s.passport(pid);
    assert_eq!(
        (p.per_call_cap.u128(), p.daily_cap.u128()),
        (2_000_000, 10_000_000)
    );
    let bad = ExecuteMsg::SetCaps {
        passport_id: id(pid),
        per_call_cap: Uint128::new(3),
        daily_cap: Uint128::new(2),
    };
    assert!(err_text(s.exec(&ada, &bad, 0).unwrap_err()).contains("daily_cap must be at least"));

    let reporter = s.reporter.to_string();
    let list = ExecuteMsg::SetAllowed {
        passport_id: id(pid),
        allowed: vec![PayeeAllowance {
            payee: reporter.clone(),
            allowance: Uint128::new(9),
        }],
    };
    assert!(err_text(s.exec(&bob, &list, 0).unwrap_err()).contains("only the passport's owner"));
    s.exec(&ada, &list, 0).unwrap();
    let p = s.passport(pid);
    assert_eq!(
        p.allowed,
        vec![PayeeAllowance {
            payee: reporter.clone(),
            allowance: Uint128::new(9)
        }]
    );

    // verify reflects the new list.
    let v: VerifyResponse = s
        .app
        .wrap()
        .query_wasm_smart(
            &s.contract,
            &QueryMsg::Verify {
                passport_id: id(pid),
                payee: reporter,
            },
        )
        .unwrap();
    assert!(v.payee_allowed);
    assert_eq!(v.payee_allowance, Uint128::new(9));
    assert_eq!(
        (v.settled_cumulative, v.settled_seq),
        (Uint128::zero(), Uint64::zero())
    );
    let v: VerifyResponse = s
        .app
        .wrap()
        .query_wasm_smart(
            &s.contract,
            &QueryMsg::Verify {
                passport_id: id(pid),
                payee: s.summarise.to_string(),
            },
        )
        .unwrap();
    assert!(!v.payee_allowed);
    assert_eq!(v.payee_allowance, Uint128::zero());

    // No changes after revoke.
    s.exec(
        &ada,
        &ExecuteMsg::Revoke {
            passport_id: id(pid),
        },
        0,
    )
    .unwrap();
    assert!(err_text(s.exec(&ada, &caps, 0).unwrap_err()).contains("revoked"));
    assert!(err_text(s.exec(&ada, &list, 0).unwrap_err()).contains("revoked"));
}

/// The timing in spec/scenarios.json "revoke_and_withdraw", without its settle steps
/// (tests/scenarios.rs runs those), so the budget stays at 100000000.
#[test]
fn revoke_then_withdraw_after_the_grace_period() {
    let mut s = Suite::new();
    let pid = s.create_standard();
    let (ada, stranger) = (s.ada.clone(), s.stranger.clone());
    let w = ExecuteMsg::Withdraw {
        passport_id: id(pid),
    };
    let r = ExecuteMsg::Revoke {
        passport_id: id(pid),
    };

    assert!(err_text(s.exec(&ada, &w, 0).unwrap_err()).contains("not revoked"));
    assert!(err_text(s.exec(&stranger, &r, 0).unwrap_err()).contains("only the passport's owner"));
    let revoked_at = s.app.block_info().time.seconds();
    let res = s.exec(&ada, &r, 0).unwrap();
    let withdraw_after = (revoked_at + 600).to_string();
    assert_eq!(
        custom_events(&res),
        vec![(
            "revoked".to_string(),
            vec![
                ("passport_id".to_string(), "1".to_string()),
                ("owner".to_string(), ada.to_string()),
                ("withdraw_after".to_string(), withdraw_after.clone()),
            ]
        )]
    );
    assert_eq!(attr(&res, "wasm", "withdraw_after"), withdraw_after);
    assert_eq!(s.passport(pid).status, Status::Revoked);
    assert!(err_text(s.exec(&ada, &r, 0).unwrap_err()).contains("revoked"));
    assert!(err_text(s.exec(&stranger, &w, 0).unwrap_err()).contains("only the passport's owner"));
    assert!(err_text(s.exec(&ada, &w, 0).unwrap_err()).contains("grace period"));

    s.advance(600);
    assert!(err_text(s.exec(&ada, &w, 0).unwrap_err()).contains("grace period"));
    s.advance(1);
    let res = s.exec(&ada, &w, 0).unwrap();
    assert_eq!(
        custom_events(&res),
        vec![(
            "withdrawn".to_string(),
            vec![
                ("passport_id".to_string(), "1".to_string()),
                ("owner".to_string(), ada.to_string()),
                ("budget".to_string(), "100000000".to_string()),
                ("bond".to_string(), "200000000".to_string()),
            ]
        )]
    );
    assert!(err_text(s.exec(&ada, &w, 0).unwrap_err()).contains("already withdrawn"));

    let p = s.passport(pid);
    assert_eq!(p.status, Status::Revoked);
    assert_eq!(
        (p.budget_remaining, p.bond),
        (Uint128::zero(), Uint128::zero())
    );
    assert_eq!(s.balance(&ada), 1_000_000_000);
    assert_eq!(s.balance(&s.contract.clone()), 0);
}

#[test]
fn withdraw_returns_only_its_own_passport() {
    let mut s = Suite::new();
    let first = s.create_standard();
    let second = s.create_standard();
    let ada = s.ada.clone();
    s.exec(
        &ada,
        &ExecuteMsg::Revoke {
            passport_id: id(first),
        },
        0,
    )
    .unwrap();
    s.advance(601);
    s.exec(
        &ada,
        &ExecuteMsg::Withdraw {
            passport_id: id(first),
        },
        0,
    )
    .unwrap();
    assert_eq!(s.balance(&s.contract.clone()), 300_000_000);
    assert_eq!(s.passport(second).status, Status::Active);
}

#[test]
fn passport_by_did_lists_every_passport_of_the_owner() {
    let mut s = Suite::new();
    s.create_standard();
    s.create_standard();
    let bob = s.bob.clone();
    let msg = s.standard_create();
    s.exec(&bob, &msg, 300_000_000).unwrap();

    let r: PassportByDidResponse = s
        .app
        .wrap()
        .query_wasm_smart(
            &s.contract,
            &QueryMsg::PassportByDid {
                did: ADA_DID.into(),
            },
        )
        .unwrap();
    assert_eq!(r.did, ADA_DID);
    assert_eq!(r.strikes, 0);
    let ids: Vec<u64> = r.passports.iter().map(|p| p.passport_id.u64()).collect();
    assert_eq!(ids, vec![1, 2]);

    let r: PassportByDidResponse = s
        .app
        .wrap()
        .query_wasm_smart(&s.contract, &QueryMsg::PassportByDid { did: "999".into() })
        .unwrap();
    assert!(r.passports.is_empty());
}

#[test]
fn unknown_passport_is_a_clean_error() {
    let s = Suite::new();
    let e = s
        .app
        .wrap()
        .query_wasm_smart::<serde_json::Value>(
            &s.contract,
            &QueryMsg::Passport { passport_id: id(7) },
        )
        .unwrap_err();
    assert!(e.to_string().contains("passport 7 not found"), "{e}");
}
