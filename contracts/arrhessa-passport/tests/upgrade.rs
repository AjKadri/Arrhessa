//! In-place upgrade: the deployed contract keeps its address and its passports when its code
//! is replaced, and only an earlier passport contract can be migrated to this one. Also the
//! instantiate checks, which need their own stored code.

mod common;

use arrhessa_passport::contract::{execute, instantiate, migrate, query};
use arrhessa_passport::msg::{ExecuteMsg, MigrateMsg, Status};
use common::*;
use cosmwasm_std::{Deps, DepsMut, Empty, Env, MessageInfo, Response, StdResult, Uint64};
use cw_multi_test::{ContractWrapper, Executor};

/// Stores the passport contract again under a new code id, as a new build would be.
fn store_passport(s: &mut Suite) -> u64 {
    s.app.store_code(Box::new(
        ContractWrapper::new(execute, instantiate, query).with_migrate(migrate),
    ))
}

#[test]
fn migrate_keeps_the_address_and_the_passports() {
    let mut s = Suite::new();
    let pid = s.create_standard();
    let deployer = s.app.api().addr_make("deployer");
    let new_code = store_passport(&mut s);

    // Only the admin may migrate.
    let ada = s.ada.clone();
    assert!(s
        .app
        .migrate_contract(ada.clone(), s.contract.clone(), &MigrateMsg {}, new_code)
        .is_err());

    let res = s
        .app
        .migrate_contract(deployer, s.contract.clone(), &MigrateMsg {}, new_code)
        .unwrap();
    assert_eq!(attr(&res, "wasm", "to_version"), env!("CARGO_PKG_VERSION"));
    let info = s.app.contract_data(&s.contract).unwrap();
    assert_eq!(info.code_id, new_code);
    let version = cw2::query_contract_info(&s.app.wrap(), s.contract.to_string()).unwrap();
    assert_eq!(version.contract, "crates.io:arrhessa-passport");
    assert_eq!(version.version, env!("CARGO_PKG_VERSION"));

    // The passport made before the upgrade is still there and still works.
    assert_eq!(s.passport(pid).status, Status::Active);
    let res = s
        .exec(
            &ada,
            &ExecuteMsg::Revoke {
                passport_id: Uint64::new(pid),
            },
            0,
        )
        .unwrap();
    assert_eq!(custom_events(&res)[0].0, "revoked");
}

fn other_instantiate(deps: DepsMut, _: Env, _: MessageInfo, _: Empty) -> StdResult<Response> {
    cw2::set_contract_version(deps.storage, "crates.io:something-else", "9.9.9")?;
    Ok(Response::new())
}
fn other_execute(_: DepsMut, _: Env, _: MessageInfo, _: Empty) -> StdResult<Response> {
    Ok(Response::new())
}
fn other_query(_: Deps, _: Env, _: Empty) -> StdResult<cosmwasm_std::Binary> {
    Ok(Default::default())
}

#[test]
fn migrate_refuses_another_contract() {
    let mut s = Suite::new();
    let deployer = s.app.api().addr_make("deployer");
    let other = s.app.store_code(Box::new(ContractWrapper::new(
        other_execute,
        other_instantiate,
        other_query,
    )));
    let addr = s
        .app
        .instantiate_contract(
            other,
            deployer.clone(),
            &Empty {},
            &[],
            "other",
            Some(deployer.to_string()),
        )
        .unwrap();
    let new_code = store_passport(&mut s);
    let err = s
        .app
        .migrate_contract(deployer, addr, &MigrateMsg {}, new_code)
        .unwrap_err();
    assert!(err_text(err).contains("only an earlier arrhessa-passport"));
}

fn newer_instantiate(deps: DepsMut, _: Env, _: MessageInfo, _: Empty) -> StdResult<Response> {
    cw2::set_contract_version(deps.storage, "crates.io:arrhessa-passport", "9.9.9")?;
    Ok(Response::new())
}

#[test]
fn migrate_refuses_a_downgrade() {
    let mut s = Suite::new();
    let deployer = s.app.api().addr_make("deployer");
    let newer = s.app.store_code(Box::new(ContractWrapper::new(
        other_execute,
        newer_instantiate,
        other_query,
    )));
    let addr = s
        .app
        .instantiate_contract(
            newer,
            deployer.clone(),
            &Empty {},
            &[],
            "newer",
            Some(deployer.to_string()),
        )
        .unwrap();
    let code = store_passport(&mut s);
    let err = s
        .app
        .migrate_contract(deployer, addr, &MigrateMsg {}, code)
        .unwrap_err();
    assert!(err_text(err).contains("from version 9.9.9 back to"));
}

#[test]
fn instantiate_refuses_an_empty_denom() {
    let mut s = Suite::new();
    let deployer = s.app.api().addr_make("deployer");
    let code = store_passport(&mut s);
    let err = s
        .app
        .instantiate_contract(
            code,
            deployer,
            &arrhessa_passport::msg::InstantiateMsg {
                denom: " ".into(),
                min_kyc_level: None,
            },
            &[],
            "empty denom",
            None,
        )
        .unwrap_err();
    assert!(err_text(err).contains("denom must not be empty"));
}
