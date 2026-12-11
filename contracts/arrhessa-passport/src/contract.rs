#[cfg(not(feature = "library"))]
use cosmwasm_std::entry_point;
use cosmwasm_std::{
    coins, to_json_binary, Addr, BankMsg, Binary, Deps, DepsMut, Env, Event, MessageInfo, Order,
    Response, StdResult, Uint128, Uint64,
};
use std::collections::BTreeSet;

use crate::did;
use crate::error::ContractError;
use crate::msg::{
    ConfigResponse, ExecuteMsg, InstantiateMsg, MigrateMsg, Passport, PassportByDidResponse,
    PayeeAllowance, QueryMsg, Status, Target, VerifyResponse,
};
use crate::state::{
    Allowance, Config, DidRecord, PassportState, CONFIG, DIDS, DID_PASSPORTS, FREEZE_AT_STRIKES,
    GRACE_SECONDS, LEDGER, MAX_PAYEES, NEXT_ID, PASSPORTS, SECONDS_PER_DAY,
};

const CONTRACT_NAME: &str = "crates.io:arrhessa-passport";
const CONTRACT_VERSION: &str = env!("CARGO_PKG_VERSION");

#[cfg_attr(not(feature = "library"), entry_point)]
pub fn instantiate(
    deps: DepsMut,
    _env: Env,
    _info: MessageInfo,
    msg: InstantiateMsg,
) -> Result<Response, ContractError> {
    cw2::set_contract_version(deps.storage, CONTRACT_NAME, CONTRACT_VERSION)?;
    let config = Config {
        denom: msg.denom,
        min_kyc_level: msg.min_kyc_level.unwrap_or(0),
    };
    CONFIG.save(deps.storage, &config)?;
    NEXT_ID.save(deps.storage, &1)?;
    Ok(Response::new()
        .add_attribute("action", "instantiate")
        .add_attribute("denom", config.denom)
        .add_attribute("min_kyc_level", config.min_kyc_level.to_string()))
}

#[cfg_attr(not(feature = "library"), entry_point)]
pub fn migrate(deps: DepsMut, _env: Env, _msg: MigrateMsg) -> Result<Response, ContractError> {
    cw2::set_contract_version(deps.storage, CONTRACT_NAME, CONTRACT_VERSION)?;
    Ok(Response::new().add_attribute("action", "migrate"))
}

#[cfg_attr(not(feature = "library"), entry_point)]
pub fn execute(
    deps: DepsMut,
    env: Env,
    info: MessageInfo,
    msg: ExecuteMsg,
) -> Result<Response, ContractError> {
    match msg {
        ExecuteMsg::CreatePassport {
            agent_pubkey,
            budget,
            bond,
            per_call_cap,
            daily_cap,
            allowed,
        } => create_passport(
            deps,
            env,
            info,
            agent_pubkey,
            budget,
            bond,
            per_call_cap,
            daily_cap,
            allowed,
        ),
        ExecuteMsg::Deposit {
            passport_id,
            target,
        } => deposit(deps, env, info, passport_id.u64(), target),
        ExecuteMsg::SetCaps {
            passport_id,
            per_call_cap,
            daily_cap,
        } => set_caps(deps, env, info, passport_id.u64(), per_call_cap, daily_cap),
        ExecuteMsg::SetAllowed {
            passport_id,
            allowed,
        } => set_allowed(deps, env, info, passport_id.u64(), allowed),
        ExecuteMsg::Revoke { passport_id } => revoke(deps, env, info, passport_id.u64()),
        ExecuteMsg::Withdraw { passport_id } => withdraw(deps, env, info, passport_id.u64()),
    }
}

// ---------------- checks shared by the handlers ----------------

/// The single coin of the configured denom attached to the message.
fn paid_amount(info: &MessageInfo, denom: &str) -> Result<Uint128, ContractError> {
    match info.funds.as_slice() {
        [c] if c.denom == denom && !c.amount.is_zero() => Ok(c.amount),
        [] => Ok(Uint128::zero()),
        _ => Err(ContractError::WrongFunds {
            denom: denom.to_string(),
        }),
    }
}

fn check_pubkey(key: &Binary) -> Result<(), ContractError> {
    match key.as_slice() {
        [0x02 | 0x03, rest @ ..] if rest.len() == 32 => Ok(()),
        _ => Err(ContractError::BadPubkey),
    }
}

fn check_caps(per_call_cap: Uint128, daily_cap: Uint128) -> Result<(), ContractError> {
    if per_call_cap.is_zero() {
        return Err(ContractError::ZeroPerCallCap);
    }
    if daily_cap < per_call_cap {
        return Err(ContractError::DailyCapBelowPerCallCap);
    }
    Ok(())
}

fn check_allowed(
    deps: Deps,
    allowed: Vec<PayeeAllowance>,
) -> Result<Vec<Allowance>, ContractError> {
    if allowed.len() > MAX_PAYEES {
        return Err(ContractError::TooManyPayees(MAX_PAYEES));
    }
    let mut seen = BTreeSet::new();
    let mut out = Vec::with_capacity(allowed.len());
    for a in allowed {
        let payee = deps.api.addr_validate(&a.payee)?;
        if !seen.insert(payee.clone()) {
            return Err(ContractError::DuplicatePayee(a.payee));
        }
        if a.allowance.is_zero() {
            return Err(ContractError::ZeroAllowance(a.payee));
        }
        out.push(Allowance {
            payee,
            allowance: a.allowance,
        });
    }
    Ok(out)
}

fn load_passport(deps: Deps, id: u64) -> Result<PassportState, ContractError> {
    PASSPORTS
        .may_load(deps.storage, id)?
        .ok_or(ContractError::PassportNotFound(id))
}

fn did_record(deps: Deps, did: &str) -> StdResult<DidRecord> {
    Ok(DIDS.may_load(deps.storage, did)?.unwrap_or_default())
}

fn status_of(p: &PassportState, rec: &DidRecord) -> Status {
    if rec.frozen_at.is_some() {
        Status::Frozen
    } else if p.revoked_at.is_some() {
        Status::Revoked
    } else {
        Status::Active
    }
}

/// Owner changes and deposits need an active passport.
fn require_active(p: &PassportState, rec: &DidRecord) -> Result<(), ContractError> {
    match status_of(p, rec) {
        Status::Active => Ok(()),
        Status::Revoked => Err(ContractError::Revoked),
        Status::Frozen => Err(ContractError::Frozen),
    }
}

fn require_owner(p: &PassportState, sender: &Addr) -> Result<(), ContractError> {
    if p.owner == *sender {
        Ok(())
    } else {
        Err(ContractError::NotOwner)
    }
}

// ---------------- execute ----------------

#[allow(clippy::too_many_arguments)]
fn create_passport(
    deps: DepsMut,
    env: Env,
    info: MessageInfo,
    agent_pubkey: Binary,
    budget: Uint128,
    bond: Uint128,
    per_call_cap: Uint128,
    daily_cap: Uint128,
    allowed: Vec<PayeeAllowance>,
) -> Result<Response, ContractError> {
    let config = CONFIG.load(deps.storage)?;

    let expected = budget.checked_add(bond)?;
    if expected.is_zero() {
        return Err(ContractError::NothingFunded);
    }
    let sent = paid_amount(&info, &config.denom)?;
    if sent != expected {
        return Err(ContractError::FundsMismatch {
            sent: sent.to_string(),
            expected: expected.to_string(),
        });
    }
    check_pubkey(&agent_pubkey)?;
    check_caps(per_call_cap, daily_cap)?;
    let allowed = check_allowed(deps.as_ref(), allowed)?;

    // The owner is a verified human: the sender must hold an active ME ID.
    let me = did::lookup(&deps.querier, info.sender.as_str()).map_err(ContractError::NoMeId)?;
    if !me.address.is_empty() && me.address != info.sender.as_str() {
        return Err(ContractError::MeIdAddressMismatch(me.address));
    }
    if !me.active {
        return Err(ContractError::MeIdNotActive);
    }
    if me.kyc_level < config.min_kyc_level {
        return Err(ContractError::KycTooLow {
            have: me.kyc_level,
            need: config.min_kyc_level,
        });
    }
    if did_record(deps.as_ref(), &me.did)?.frozen_at.is_some() {
        return Err(ContractError::DidFrozen);
    }

    let id = NEXT_ID.load(deps.storage)?;
    NEXT_ID.save(deps.storage, &(id + 1))?;
    let p = PassportState {
        id,
        owner: info.sender.clone(),
        owner_did: me.did.clone(),
        kyc_level: me.kyc_level,
        agent_pubkey,
        budget,
        bond,
        per_call_cap,
        daily_cap,
        spent_today: Uint128::zero(),
        spent_day: env.block.time.seconds() / SECONDS_PER_DAY,
        allowed,
        revoked_at: None,
        withdrawn: false,
        created_at: env.block.time,
    };
    PASSPORTS.save(deps.storage, id, &p)?;
    DID_PASSPORTS.save(deps.storage, (&me.did, id), &())?;

    // No custom event: spec/scenarios.json expects none for create_passport.
    Ok(Response::new()
        .add_attribute("action", "create_passport")
        .add_attribute("passport_id", id.to_string())
        .add_attribute("owner", info.sender)
        .add_attribute("owner_did", me.did))
}

fn deposit(
    deps: DepsMut,
    _env: Env,
    info: MessageInfo,
    id: u64,
    target: Target,
) -> Result<Response, ContractError> {
    let config = CONFIG.load(deps.storage)?;
    let mut p = load_passport(deps.as_ref(), id)?;
    require_active(&p, &did_record(deps.as_ref(), &p.owner_did)?)?;
    let amount = paid_amount(&info, &config.denom)?;
    if amount.is_zero() {
        return Err(ContractError::WrongFunds {
            denom: config.denom,
        });
    }
    let target_name = match target {
        Target::Budget => {
            p.budget = p.budget.checked_add(amount)?;
            "budget"
        }
        Target::Bond => {
            p.bond = p.bond.checked_add(amount)?;
            "bond"
        }
    };
    PASSPORTS.save(deps.storage, id, &p)?;
    Ok(Response::new()
        .add_attribute("action", "deposit")
        .add_attribute("passport_id", id.to_string())
        .add_attribute("target", target_name)
        .add_attribute("amount", amount)
        .add_attribute("budget_remaining", p.budget)
        .add_attribute("bond", p.bond))
}

fn set_caps(
    deps: DepsMut,
    _env: Env,
    info: MessageInfo,
    id: u64,
    per_call_cap: Uint128,
    daily_cap: Uint128,
) -> Result<Response, ContractError> {
    let mut p = load_passport(deps.as_ref(), id)?;
    require_owner(&p, &info.sender)?;
    require_active(&p, &did_record(deps.as_ref(), &p.owner_did)?)?;
    check_caps(per_call_cap, daily_cap)?;
    p.per_call_cap = per_call_cap;
    p.daily_cap = daily_cap;
    PASSPORTS.save(deps.storage, id, &p)?;
    Ok(Response::new()
        .add_attribute("action", "set_caps")
        .add_attribute("passport_id", id.to_string())
        .add_attribute("per_call_cap", per_call_cap)
        .add_attribute("daily_cap", daily_cap))
}

fn set_allowed(
    deps: DepsMut,
    _env: Env,
    info: MessageInfo,
    id: u64,
    allowed: Vec<PayeeAllowance>,
) -> Result<Response, ContractError> {
    let mut p = load_passport(deps.as_ref(), id)?;
    require_owner(&p, &info.sender)?;
    require_active(&p, &did_record(deps.as_ref(), &p.owner_did)?)?;
    p.allowed = check_allowed(deps.as_ref(), allowed)?;
    PASSPORTS.save(deps.storage, id, &p)?;
    Ok(Response::new()
        .add_attribute("action", "set_allowed")
        .add_attribute("passport_id", id.to_string())
        .add_attribute("payees", p.allowed.len().to_string()))
}

fn revoke(deps: DepsMut, env: Env, info: MessageInfo, id: u64) -> Result<Response, ContractError> {
    let mut p = load_passport(deps.as_ref(), id)?;
    require_owner(&p, &info.sender)?;
    // A frozen passport can still be revoked, so the owner can later withdraw what is left.
    if p.revoked_at.is_some() {
        return Err(ContractError::Revoked);
    }
    p.revoked_at = Some(env.block.time);
    PASSPORTS.save(deps.storage, id, &p)?;
    Ok(Response::new()
        .add_attribute("action", "revoke")
        .add_attribute("passport_id", id.to_string())
        .add_attribute(
            "withdraw_after",
            (env.block.time.seconds() + GRACE_SECONDS).to_string(),
        ))
}

fn withdraw(
    deps: DepsMut,
    env: Env,
    info: MessageInfo,
    id: u64,
) -> Result<Response, ContractError> {
    let config = CONFIG.load(deps.storage)?;
    let mut p = load_passport(deps.as_ref(), id)?;
    require_owner(&p, &info.sender)?;
    let revoked_at = p.revoked_at.ok_or(ContractError::NotRevoked)?;
    if p.withdrawn {
        return Err(ContractError::AlreadyWithdrawn);
    }
    // Withdraw opens strictly after the grace period: settles still pay at exactly +600 s.
    let mut opens = revoked_at.seconds() + GRACE_SECONDS;
    if let Some(frozen_at) = did_record(deps.as_ref(), &p.owner_did)?.frozen_at {
        opens = opens.max(frozen_at.seconds() + GRACE_SECONDS);
    }
    if env.block.time.seconds() <= opens {
        return Err(ContractError::GracePeriod(opens + 1));
    }

    let (budget, bond) = (p.budget, p.bond);
    p.budget = Uint128::zero();
    p.bond = Uint128::zero();
    p.withdrawn = true;
    PASSPORTS.save(deps.storage, id, &p)?;

    let total = budget.checked_add(bond)?;
    let mut res = Response::new()
        .add_attribute("action", "withdraw")
        .add_event(
            Event::new("withdrawn")
                .add_attribute("passport_id", id.to_string())
                .add_attribute("owner", p.owner.as_str())
                .add_attribute("budget", budget)
                .add_attribute("bond", bond),
        );
    if !total.is_zero() {
        res = res.add_message(BankMsg::Send {
            to_address: p.owner.into_string(),
            amount: coins(total.u128(), config.denom),
        });
    }
    Ok(res)
}

// ---------------- query ----------------

#[cfg_attr(not(feature = "library"), entry_point)]
pub fn query(deps: Deps, env: Env, msg: QueryMsg) -> StdResult<Binary> {
    match msg {
        QueryMsg::Passport { passport_id } => {
            let p = load_passport(deps, passport_id.u64()).map_err(to_std)?;
            to_json_binary(&view(deps, &env, &p)?)
        }
        QueryMsg::Verify { passport_id, payee } => {
            let p = load_passport(deps, passport_id.u64()).map_err(to_std)?;
            let payee = deps.api.addr_validate(&payee)?;
            let allowance = p.allowed.iter().find(|a| a.payee == payee);
            let ledger = LEDGER
                .may_load(deps.storage, (p.id, &payee))?
                .unwrap_or_default();
            to_json_binary(&VerifyResponse {
                passport: view(deps, &env, &p)?,
                payee_allowed: allowance.is_some(),
                settled_cumulative: ledger.settled_cumulative,
                settled_seq: Uint64::new(ledger.settled_seq),
                payee_allowance: allowance.map(|a| a.allowance).unwrap_or_default(),
            })
        }
        QueryMsg::PassportByDid { did } => {
            let rec = did_record(deps, &did)?;
            let ids: Vec<u64> = DID_PASSPORTS
                .prefix(&did)
                .keys(deps.storage, None, None, Order::Ascending)
                .collect::<StdResult<_>>()?;
            let mut passports = Vec::with_capacity(ids.len());
            for id in ids {
                let p = load_passport(deps, id).map_err(to_std)?;
                passports.push(view(deps, &env, &p)?);
            }
            to_json_binary(&PassportByDidResponse {
                did,
                strikes: rec.strikes,
                passports,
            })
        }
        QueryMsg::Config {} => {
            let c = CONFIG.load(deps.storage)?;
            to_json_binary(&ConfigResponse {
                denom: c.denom,
                min_kyc_level: c.min_kyc_level,
                grace_seconds: GRACE_SECONDS,
                freeze_at_strikes: FREEZE_AT_STRIKES,
                max_payees: MAX_PAYEES as u32,
            })
        }
    }
}

fn to_std(e: ContractError) -> cosmwasm_std::StdError {
    match e {
        ContractError::Std(s) => s,
        other => cosmwasm_std::StdError::generic_err(other.to_string()),
    }
}

/// The spec's `Passport` object for a stored passport.
fn view(deps: Deps, env: &Env, p: &PassportState) -> StdResult<Passport> {
    let rec = did_record(deps, &p.owner_did)?;
    let today = env.block.time.seconds() / SECONDS_PER_DAY;
    Ok(Passport {
        passport_id: Uint64::new(p.id),
        owner: p.owner.to_string(),
        owner_did: p.owner_did.clone(),
        kyc_level: p.kyc_level.to_string(),
        agent_pubkey: p.agent_pubkey.clone(),
        status: status_of(p, &rec),
        budget_remaining: p.budget,
        bond: p.bond,
        per_call_cap: p.per_call_cap,
        daily_cap: p.daily_cap,
        spent_today: if p.spent_day == today {
            p.spent_today
        } else {
            Uint128::zero()
        },
        allowed: p
            .allowed
            .iter()
            .map(|a| PayeeAllowance {
                payee: a.payee.to_string(),
                allowance: a.allowance,
            })
            .collect(),
        strikes: rec.strikes,
    })
}
