//! Settle and report_equivocation edge cases the spec scenarios don't cover: who signed, for
//! which chain and contract, and malformed reports. The rules themselves are covered by
//! tests/scenarios.rs.

mod common;

use arrhessa_passport::msg::{ExecuteMsg, SignedIou};
use common::{custom_events, err_text, Suite, AGENT_PRIVATE_KEY_HEX};
use cosmwasm_std::{Binary, Uint128};
use k256::elliptic_curve::ops::Neg;
use k256::elliptic_curve::PrimeField;

fn setup() -> (Suite, u64) {
    let mut s = Suite::new();
    let id = s.create_standard();
    (s, id)
}

#[test]
fn test_key_matches_the_pubkey_the_suite_uses() {
    let key = k256::ecdsa::SigningKey::from_slice(&common::hex(AGENT_PRIVATE_KEY_HEX)).unwrap();
    let pk = key.verifying_key().to_encoded_point(true);
    assert_eq!(pk.as_bytes(), Suite::pubkey().as_slice());
}

#[test]
fn a_good_iou_pays_the_payee_whoever_submits_it() {
    let (mut s, id) = setup();
    let (stranger, summarise) = (s.stranger.clone(), s.summarise.clone());
    let iou = s.iou(id, &summarise, 2_000_000, 2);
    let res = s.settle(&stranger, iou).unwrap();
    assert_eq!(custom_events(&res)[0].0, "settled");
    assert_eq!(s.balance(&summarise), 2_000_000);
    assert_eq!(s.balance(&stranger), 1_000_000_000);
}

#[test]
fn an_iou_signed_by_another_key_is_rejected() {
    let (mut s, id) = setup();
    let summarise = s.summarise.clone();
    let iou = s.iou_signed_by(&"22".repeat(32), id, &summarise, 1_000_000, 1);
    let e = err_text(s.settle(&summarise, iou).unwrap_err());
    assert!(e.contains("not a valid low-S signature"), "{e}");
}

#[test]
fn a_changed_amount_breaks_the_signature() {
    let (mut s, id) = setup();
    let summarise = s.summarise.clone();
    let mut iou = s.iou(id, &summarise, 1_000_000, 1);
    iou.cumulative_amount = Uint128::new(1_000_001);
    assert!(s.settle(&summarise, iou).is_err());
    let mut iou = s.iou(id, &summarise, 1_000_000, 1);
    iou.payee = s.translate.to_string();
    assert!(s.settle(&summarise, iou).is_err());
}

#[test]
fn a_high_s_signature_is_rejected() {
    let (mut s, id) = setup();
    let summarise = s.summarise.clone();
    let mut iou = s.iou(id, &summarise, 1_000_000, 1);
    // (r, n - s) is just as valid to the host's verify, but the spec allows only low-S.
    let bytes = iou.signature.to_vec();
    let s_bytes: [u8; 32] = bytes[32..].try_into().unwrap();
    let s_scalar = k256::Scalar::from_repr(s_bytes.into()).unwrap();
    let mut high = bytes[..32].to_vec();
    high.extend_from_slice(&s_scalar.neg().to_bytes());
    iou.signature = Binary::from(high);
    let e = err_text(s.settle(&summarise, iou).unwrap_err());
    assert!(e.contains("low-S"), "{e}");
}

#[test]
fn an_iou_for_another_chain_or_contract_is_rejected() {
    let (mut s, id) = setup();
    let summarise = s.summarise.clone();
    // Signed for another chain id.
    let good_chain = s.app.block_info().chain_id;
    s.app.update_block(|b| b.chain_id = "mechain_1-1".into());
    let other_chain = s.iou(id, &summarise, 1_000_000, 1);
    s.app.update_block(|b| b.chain_id = good_chain.clone());
    assert!(s.settle(&summarise, other_chain).is_err());
    // Signed for another contract address.
    let real = s.contract.clone();
    s.contract = s.app.api().addr_make("other-contract");
    let other_contract = s.iou(id, &summarise, 1_000_000, 1);
    s.contract = real;
    assert!(s.settle(&summarise, other_contract).is_err());
    // The same IOU for the right chain and contract settles.
    let iou = s.iou(id, &summarise, 1_000_000, 1);
    assert!(s.settle(&summarise, iou).is_ok());
}

#[test]
fn seq_zero_and_backwards_amounts_are_errors() {
    let (mut s, id) = setup();
    let summarise = s.summarise.clone();
    let iou = s.iou(id, &summarise, 0, 0);
    assert!(err_text(s.settle(&summarise, iou).unwrap_err()).contains("seq starts at 1"));
    let iou = s.iou(id, &summarise, 2_000_000, 2);
    s.settle(&summarise, iou).unwrap();
    let iou = s.iou(id, &summarise, 1_000_000, 3);
    assert!(err_text(s.settle(&summarise, iou).unwrap_err()).contains("went backwards"));
}

#[test]
fn settle_takes_no_funds() {
    let (mut s, id) = setup();
    let (ada, summarise) = (s.ada.clone(), s.summarise.clone());
    let iou = s.iou(id, &summarise, 1_000_000, 1);
    let e = s.exec(&ada, &ExecuteMsg::Settle { iou }, 5).unwrap_err();
    assert!(err_text(e).contains("takes no funds"));
}

#[test]
fn a_new_day_resets_the_daily_cap() {
    let (mut s, id) = setup();
    let summarise = s.summarise.clone();
    let iou = s.iou(id, &summarise, 1_000_000, 1);
    s.settle(&summarise, iou).unwrap();
    assert_eq!(s.passport(id).spent_today, Uint128::new(1_000_000));
    s.advance(86_400);
    assert_eq!(s.passport(id).spent_today, Uint128::zero());
    let iou = s.iou(id, &summarise, 2_000_000, 2);
    s.settle(&summarise, iou).unwrap();
    assert_eq!(s.passport(id).spent_today, Uint128::new(1_000_000));
}

fn report(
    s: &mut Suite,
    first: SignedIou,
    second: SignedIou,
) -> anyhow::Result<cw_multi_test::AppResponse> {
    let reporter = s.reporter.clone();
    s.exec(
        &reporter,
        &ExecuteMsg::ReportEquivocation { first, second },
        0,
    )
}

#[test]
fn reports_that_are_not_equivocations_fail() {
    let (mut s, id) = setup();
    let (sm, tr) = (s.summarise.clone(), s.translate.clone());
    // Same amount twice.
    let (a, b) = (s.iou(id, &sm, 1_000_000, 1), s.iou(id, &sm, 1_000_000, 1));
    assert!(err_text(report(&mut s, a, b).unwrap_err()).contains("not an equivocation"));
    // Different seqs.
    let (a, b) = (s.iou(id, &sm, 1_000_000, 1), s.iou(id, &sm, 2_000_000, 2));
    assert!(report(&mut s, a, b).is_err());
    // Different payees.
    let (a, b) = (s.iou(id, &sm, 1_000_000, 1), s.iou(id, &tr, 2_000_000, 1));
    assert!(report(&mut s, a, b).is_err());
    // One of them not signed by the agent.
    let a = s.iou(id, &sm, 1_000_000, 1);
    let b = s.iou_signed_by(&"22".repeat(32), id, &sm, 2_000_000, 1);
    assert!(report(&mut s, a, b).is_err());
    assert_eq!(s.passport(id).strikes, 0);
}

#[test]
fn the_reporter_reward_is_paid_once_per_passport() {
    let (mut s, id) = setup();
    let (sm, tr, reporter) = (s.summarise.clone(), s.translate.clone(), s.reporter.clone());
    let (a, b) = (s.iou(id, &sm, 1_000_000, 1), s.iou(id, &sm, 2_000_000, 1));
    report(&mut s, a, b).unwrap();
    // 10% of the 200 MEC bond as it was before this report slashed the payee's 1 MEC.
    assert_eq!(s.balance(&reporter), 20_000_000);
    let (a, b) = (s.iou(id, &tr, 1_000_000, 1), s.iou(id, &tr, 3_000_000, 1));
    let res = report(&mut s, a, b).unwrap();
    let kinds: Vec<_> = custom_events(&res).into_iter().map(|e| e.0).collect();
    assert_eq!(kinds, ["strike", "slashed"]);
    assert_eq!(s.balance(&reporter), 20_000_000);
}

#[test]
fn withdrawing_twice_is_an_error() {
    let (mut s, id) = setup();
    let ada = s.ada.clone();
    s.exec(
        &ada,
        &ExecuteMsg::Revoke {
            passport_id: id.into(),
        },
        0,
    )
    .unwrap();
    s.advance(601);
    s.exec(
        &ada,
        &ExecuteMsg::Withdraw {
            passport_id: id.into(),
        },
        0,
    )
    .unwrap();
    let e = s
        .exec(
            &ada,
            &ExecuteMsg::Withdraw {
                passport_id: id.into(),
            },
            0,
        )
        .unwrap_err();
    assert!(err_text(e).contains("already withdrawn"));
}

#[test]
fn withdraw_with_nothing_left_is_an_error() {
    let mut s = Suite::new();
    let (ada, summarise) = (s.ada.clone(), s.summarise.clone());
    // No bond, and a budget the payee spends in full.
    let mut msg = s.standard_create();
    if let ExecuteMsg::CreatePassport { budget, bond, .. } = &mut msg {
        *budget = Uint128::new(2_000_000);
        *bond = Uint128::zero();
    }
    let res = s.exec(&ada, &msg, 2_000_000).unwrap();
    let id: u64 = common::attr(&res, "wasm", "passport_id").parse().unwrap();
    let iou = s.iou(id, &summarise, 2_000_000, 2);
    s.settle(&summarise, iou).unwrap();
    assert_eq!(s.passport(id).budget_remaining, Uint128::zero());
    let pid = id.into();
    s.exec(&ada, &ExecuteMsg::Revoke { passport_id: pid }, 0)
        .unwrap();
    s.advance(601);
    let e = s
        .exec(&ada, &ExecuteMsg::Withdraw { passport_id: pid }, 0)
        .unwrap_err();
    assert!(err_text(e).contains("nothing to withdraw"));
}

/// Three settles to a payee that isn't on the list: three strikes freeze the owner's DID.
fn freeze(s: &mut Suite, id: u64) {
    let stranger = s.stranger.clone();
    for seq in 1..=3 {
        let iou = s.iou(id, &stranger, 1_000_000 * seq as u128, seq);
        s.settle(&stranger, iou).unwrap();
    }
    assert_eq!(
        s.passport(id).status,
        arrhessa_passport::msg::Status::Frozen
    );
}

#[test]
fn after_a_freeze_a_report_that_pays_nothing_leaves_honest_ious_open() {
    let (mut s, id) = setup();
    let (summarise, reporter) = (s.summarise.clone(), s.reporter.clone());
    freeze(&mut s, id);
    // A forged pair at a far-off seq, from whoever holds the agent key.
    let (a, b) = (
        s.iou(id, &summarise, 900_000_000, 1_000_000),
        s.iou(id, &summarise, 901_000_000, 1_000_000),
    );
    report(&mut s, a, b).unwrap();
    assert_eq!(s.balance(&summarise), 0);
    assert_eq!(s.balance(&reporter), 0);
    // The payee's honest IOU still settles from the budget during the freeze grace period.
    let iou = s.iou(id, &summarise, 3_000_000, 3);
    let res = s.settle(&summarise, iou).unwrap();
    assert_eq!(custom_events(&res)[0].0, "settled");
    assert_eq!(s.balance(&summarise), 3_000_000);
}

#[test]
fn a_report_after_the_revoke_grace_period_pays_nothing() {
    let (mut s, id) = setup();
    let (ada, summarise, reporter) = (s.ada.clone(), s.summarise.clone(), s.reporter.clone());
    s.exec(
        &ada,
        &ExecuteMsg::Revoke {
            passport_id: id.into(),
        },
        0,
    )
    .unwrap();
    s.advance(601);
    let bond = s.passport(id).bond;
    let (a, b) = (
        s.iou(id, &summarise, 1_000_000, 1),
        s.iou(id, &summarise, 2_000_000, 1),
    );
    report(&mut s, a, b).unwrap();
    assert_eq!(s.balance(&summarise), 0);
    assert_eq!(s.balance(&reporter), 0);
    assert_eq!(s.passport(id).bond, bond);
}

#[test]
fn a_frozen_did_counts_no_more_strikes() {
    let (mut s, id) = setup();
    let (summarise, stranger) = (s.summarise.clone(), s.stranger.clone());
    freeze(&mut s, id);
    assert_eq!(s.passport(id).strikes, 3);
    // Still in the freeze grace period: an unlisted payee is refused but adds no strike.
    let iou = s.iou(id, &stranger, 4_000_000, 4);
    let res = s.settle(&stranger, iou).unwrap();
    let types: Vec<String> = custom_events(&res).into_iter().map(|e| e.0).collect();
    assert_eq!(types, ["refused"]);
    // Neither does an equivocation report.
    let (a, b) = (
        s.iou(id, &summarise, 1_000_000, 1),
        s.iou(id, &summarise, 2_000_000, 1),
    );
    let res = report(&mut s, a, b).unwrap();
    assert!(custom_events(&res)
        .iter()
        .all(|e| e.0 != "strike" && e.0 != "frozen"));
    assert_eq!(s.passport(id).strikes, 3);
}

fn settled_of(s: &Suite, id: u64, payee: &cosmwasm_std::Addr) -> (u128, u64) {
    let v: arrhessa_passport::msg::VerifyResponse = s
        .app
        .wrap()
        .query_wasm_smart(
            &s.contract,
            &arrhessa_passport::msg::QueryMsg::Verify {
                passport_id: cosmwasm_std::Uint64::new(id),
                payee: payee.to_string(),
            },
        )
        .unwrap();
    (v.settled_cumulative.u128(), v.settled_seq.u64())
}

#[test]
fn a_report_on_a_settled_seq_does_not_block_later_ious() {
    let (mut s, id) = setup();
    let sm = s.summarise.clone();
    let iou = s.iou(id, &sm, 5_000_000, 5);
    s.settle(&sm, iou).unwrap();
    // A faulty agent signs seq 3 twice; seq 3 is long settled.
    let (a, b) = (s.iou(id, &sm, 3_000_000, 3), s.iou(id, &sm, 9_000_000, 3));
    report(&mut s, a, b).unwrap();
    assert_eq!(settled_of(&s, id, &sm), (5_000_000, 5));
    // The genuine next IOU still settles.
    let iou = s.iou(id, &sm, 6_000_000, 6);
    let res = s.settle(&sm, iou).unwrap();
    assert_eq!(custom_events(&res)[0].0, "settled");
    assert_eq!(s.balance(&sm), 6_000_000);
}

#[test]
fn reports_naming_two_passports_say_so() {
    let (mut s, id) = setup();
    let other = s.create_standard();
    let sm = s.summarise.clone();
    let (a, b) = (
        s.iou(id, &sm, 1_000_000, 1),
        s.iou(other, &sm, 2_000_000, 1),
    );
    assert!(err_text(report(&mut s, a, b).unwrap_err()).contains("not an equivocation"));
}
