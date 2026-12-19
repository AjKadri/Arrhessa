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
    PayeeAllowance, QueryMsg, SignedIou, Status, Target, VerifyResponse,
};
use crate::state::{
    Allowance, Config, DidRecord, PassportState, PayeeLedger, CONFIG, DIDS, DID_PASSPORTS,
    FREEZE_AT_STRIKES, GRACE_SECONDS, LEDGER, MAX_PAYEES, NEXT_ID, PASSPORTS, REPORTED,
    REPORTER_REWARD_PERCENT, SECONDS_PER_DAY,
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
    if msg.denom.trim().is_empty() {
        return Err(ContractError::EmptyDenom);
    }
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
    // Only an earlier passport contract may become this one: its storage is what we read.
    let previous = cw2::get_contract_version(deps.storage)?;
    if previous.contract != CONTRACT_NAME {
        return Err(ContractError::WrongMigration {
            from: previous.contract,
        });
    }
    // Never back to an older version: its code may not read what this one stored.
    if version_tuple(&previous.version) > version_tuple(CONTRACT_VERSION) {
        return Err(ContractError::Downgrade {
            from: previous.version,
            to: CONTRACT_VERSION.to_string(),
        });
    }
    cw2::set_contract_version(deps.storage, CONTRACT_NAME, CONTRACT_VERSION)?;
    Ok(Response::new()
        .add_attribute("action", "migrate")
        .add_attribute("from_version", previous.version)
        .add_attribute("to_version", CONTRACT_VERSION))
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
        ExecuteMsg::Settle { iou } => settle(deps, env, info, iou),
        ExecuteMsg::ReportEquivocation { first, second } => {
            report_equivocation(deps, env, info, first, second)
        }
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

/// "1.2.3" as (1, 2, 3); anything after a '-' or '+' and any part that isn't a number reads as 0.
fn version_tuple(v: &str) -> (u64, u64, u64) {
    let core = v.split(['-', '+']).next().unwrap_or("");
    let mut parts = core.split('.').map(|x| x.parse::<u64>().unwrap_or(0));
    (
        parts.next().unwrap_or(0),
        parts.next().unwrap_or(0),
        parts.next().unwrap_or(0),
    )
}

fn check_pubkey(deps: Deps, key: &Binary) -> Result<(), ContractError> {
    if !matches!(key.as_slice(), [0x02 | 0x03, rest @ ..] if rest.len() == 32) {
        return Err(ContractError::BadPubkey);
    }
    // The right shape is not enough: an x with no point on the curve would make every IOU
    // unverifiable. Verifying any well-formed signature parses the key as a point, so a key that
    // does not parse comes back as an error rather than a plain "no".
    let mut sig = [0u8; 64];
    sig[31] = 1;
    sig[63] = 1;
    deps.api
        .secp256k1_verify(&[1u8; 32], &sig, key.as_slice())
        .map(|_| ())
        .map_err(|_| ContractError::BadPubkey)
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
    check_pubkey(deps.as_ref(), &agent_pubkey)?;
    check_caps(per_call_cap, daily_cap)?;
    let allowed = check_allowed(deps.as_ref(), allowed)?;

    // The owner is a verified human: the sender must hold an active ME ID.
    let me = did::lookup(&deps.querier, info.sender.as_str()).map_err(ContractError::NoMeId)?;
    if me.address != info.sender.as_str() {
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
        reward_paid: false,
    };
    PASSPORTS.save(deps.storage, id, &p)?;
    DID_PASSPORTS.save(deps.storage, (&me.did, id), &())?;

    // The `wasm` attributes stay for readers that used them before passport_created existed.
    Ok(Response::new()
        .add_attribute("action", "create_passport")
        .add_attribute("passport_id", id.to_string())
        .add_attribute("owner", info.sender.as_str())
        .add_attribute("owner_did", me.did.as_str())
        .add_event(
            Event::new("passport_created")
                .add_attribute("passport_id", id.to_string())
                .add_attribute("owner", info.sender)
                .add_attribute("owner_did", me.did)
                .add_attribute("kyc_level", me.kyc_level.to_string())
                .add_attribute("budget", budget.to_string())
                .add_attribute("bond", bond.to_string()),
        ))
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
    let withdraw_after = (env.block.time.seconds() + GRACE_SECONDS).to_string();
    Ok(Response::new()
        .add_attribute("action", "revoke")
        .add_attribute("passport_id", id.to_string())
        .add_attribute("withdraw_after", withdraw_after.as_str())
        .add_event(
            Event::new("revoked")
                .add_attribute("passport_id", id.to_string())
                .add_attribute("owner", p.owner)
                .add_attribute("withdraw_after", withdraw_after),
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
    let total = budget.checked_add(bond)?;
    if total.is_zero() {
        return Err(ContractError::NothingToWithdraw);
    }
    p.budget = Uint128::zero();
    p.bond = Uint128::zero();
    p.withdrawn = true;
    PASSPORTS.save(deps.storage, id, &p)?;

    Ok(Response::new()
        .add_attribute("action", "withdraw")
        .add_event(
            Event::new("withdrawn")
                .add_attribute("passport_id", id.to_string())
                .add_attribute("owner", p.owner.as_str())
                .add_attribute("budget", budget)
                .add_attribute("bond", bond),
        )
        .add_message(BankMsg::Send {
            to_address: p.owner.into_string(),
            amount: coins(total.u128(), config.denom),
        }))
}

// ---------------- settle and equivocation ----------------

/// An IOU whose signature checked out.
struct Iou {
    payee: Addr,
    cumulative: Uint128,
    seq: u64,
}

fn no_funds(info: &MessageInfo) -> Result<(), ContractError> {
    if info.funds.is_empty() {
        Ok(())
    } else {
        Err(ContractError::NoFundsExpected)
    }
}

/// Checks the agent's signature over the IOU as this contract on this chain would sign it
/// (spec/iou.md), then that seq starts at 1.
fn check_iou(
    deps: Deps,
    env: &Env,
    p: &PassportState,
    signed: &SignedIou,
) -> Result<Iou, ContractError> {
    let payee = deps.api.addr_validate(&signed.payee)?;
    let fields = arrhessa_iou::IouFields {
        chain_id: &env.block.chain_id,
        contract: env.contract.address.as_str(),
        passport_id: p.id,
        payee: payee.as_str(),
        cumulative_amount: signed.cumulative_amount.u128(),
        seq: signed.seq.u64(),
    };
    let digest = arrhessa_iou::digest(&fields).map_err(|e| match e {
        arrhessa_iou::EncodeError::TooLong(what) => ContractError::IouTooLong(what),
    })?;
    let sig = signed.signature.as_slice();
    // The host accepts high-S signatures too; the spec allows only low-S, so an IOU has one
    // valid signature and its signature cannot be changed into a second "different" IOU.
    if !arrhessa_iou::is_low_s(sig)
        || !deps
            .api
            .secp256k1_verify(&digest, sig, p.agent_pubkey.as_slice())
            .unwrap_or(false)
    {
        return Err(ContractError::BadSignature);
    }
    if signed.seq.is_zero() {
        return Err(ContractError::ZeroSeq);
    }
    Ok(Iou {
        payee,
        cumulative: signed.cumulative_amount,
        seq: signed.seq.u64(),
    })
}

/// More than `GRACE_SECONDS` have passed since `since`.
fn grace_over(since: Option<cosmwasm_std::Timestamp>, now: u64) -> bool {
    since.is_some_and(|t| now > t.seconds() + GRACE_SECONDS)
}

/// The most the calls between two seqs may add up to: `delta_seq` calls of `per_call_cap` each.
fn capped(delta: Uint128, delta_seq: u64, per_call_cap: Uint128) -> Uint128 {
    delta.min(Uint128::from(delta_seq).saturating_mul(per_call_cap))
}

fn allowance_of(p: &PassportState, payee: &Addr) -> Option<Uint128> {
    p.allowed
        .iter()
        .find(|a| a.payee == *payee)
        .map(|a| a.allowance)
}

/// Collects what one settle or report does: events in order and payments out.
struct Outcome {
    events: Vec<Event>,
    pays: Vec<(Addr, Uint128)>,
}

impl Outcome {
    fn new() -> Self {
        Outcome {
            events: vec![],
            pays: vec![],
        }
    }

    fn pay(&mut self, to: &Addr, amount: Uint128) {
        if !amount.is_zero() {
            self.pays.push((to.clone(), amount));
        }
    }

    /// Adds a strike to the owner's DID; the strike that reaches the threshold freezes it.
    fn strike(
        &mut self,
        deps: &mut DepsMut,
        now: cosmwasm_std::Timestamp,
        p: &PassportState,
        reason: &str,
    ) -> StdResult<bool> {
        let mut rec = DIDS
            .may_load(deps.storage, &p.owner_did)?
            .unwrap_or_default();
        // A frozen DID counts no more strikes: the count stays at the one that froze it, and the
        // refusal that would have been a strike is still refused and still closes the IOU.
        if rec.frozen_at.is_some() {
            return Ok(false);
        }
        rec.strikes += 1;
        if rec.strikes >= FREEZE_AT_STRIKES && rec.frozen_at.is_none() {
            rec.frozen_at = Some(now);
        }
        DIDS.save(deps.storage, &p.owner_did, &rec)?;
        self.events.push(
            Event::new("strike")
                .add_attribute("passport_id", p.id.to_string())
                .add_attribute("owner_did", &p.owner_did)
                .add_attribute("reason", reason)
                .add_attribute("strikes", rec.strikes.to_string()),
        );
        Ok(true)
    }

    /// Pays `amount` from the bond to `to`. Callers have already limited it to the bond.
    fn slash(&mut self, p: &mut PassportState, to: &Addr, amount: Uint128) -> StdResult<()> {
        if amount.is_zero() {
            return Ok(());
        }
        p.bond = p.bond.checked_sub(amount)?;
        self.pay(to, amount);
        self.events.push(
            Event::new("slashed")
                .add_attribute("passport_id", p.id.to_string())
                .add_attribute("owner_did", &p.owner_did)
                .add_attribute("payee", to.as_str())
                .add_attribute("amount", amount)
                .add_attribute("bond_remaining", p.bond),
        );
        Ok(())
    }

    /// Emitted once, by the strike that reaches the threshold. Call it only after a strike that
    /// was recorded, since a frozen DID records no more.
    fn frozen(&mut self, deps: &DepsMut, p: &PassportState) -> StdResult<()> {
        let rec = DIDS
            .may_load(deps.storage, &p.owner_did)?
            .unwrap_or_default();
        if rec.strikes == FREEZE_AT_STRIKES {
            self.events.push(
                Event::new("frozen")
                    .add_attribute("passport_id", p.id.to_string())
                    .add_attribute("owner_did", &p.owner_did)
                    .add_attribute("strikes", rec.strikes.to_string()),
            );
        }
        Ok(())
    }

    fn into_response(self, action: &str, denom: &str) -> Response {
        let mut res = Response::new()
            .add_attribute("action", action)
            .add_events(self.events);
        for (to, amount) in self.pays {
            res = res.add_message(BankMsg::Send {
                to_address: to.into_string(),
                amount: coins(amount.u128(), denom),
            });
        }
        res
    }
}

fn settle(
    mut deps: DepsMut,
    env: Env,
    info: MessageInfo,
    signed: SignedIou,
) -> Result<Response, ContractError> {
    no_funds(&info)?;
    let config = CONFIG.load(deps.storage)?;
    let id = signed.passport_id.u64();
    let mut p = load_passport(deps.as_ref(), id)?;
    let iou = check_iou(deps.as_ref(), &env, &p, &signed)?;
    let last = LEDGER
        .may_load(deps.storage, (id, &iou.payee))?
        .unwrap_or_default();
    let mut out = Outcome::new();
    // Already settled: resubmitting is harmless.
    if iou.seq <= last.settled_seq {
        return Ok(out.into_response("settle", &config.denom));
    }
    let delta = iou
        .cumulative
        .checked_sub(last.settled_cumulative)
        .map_err(|_| ContractError::CumulativeBackwards {
            settled: last.settled_cumulative.to_string(),
            iou: iou.cumulative.to_string(),
        })?;

    let now = env.block.time.seconds();
    let today = now / SECONDS_PER_DAY;
    let spent_today = if p.spent_day == today {
        p.spent_today
    } else {
        Uint128::zero()
    };
    let frozen_at = did_record(deps.as_ref(), &p.owner_did)?.frozen_at;

    // What this IOU comes to: (refusal, paid from the budget, owed from the bond, strike?).
    // A strike also closes the IOU; a refusal without one leaves it open.
    let (refusal, pay, owed_from_bond, strike) = if grace_over(frozen_at, now) {
        (Some("frozen"), Uint128::zero(), Uint128::zero(), false)
    } else if grace_over(p.revoked_at, now) {
        (Some("revoked"), Uint128::zero(), Uint128::zero(), false)
    } else if allowance_of(&p, &iou.payee).is_none() {
        // An unlisted payee gets nothing, not even from the bond.
        (
            Some("payee_not_allowed"),
            Uint128::zero(),
            Uint128::zero(),
            true,
        )
    } else {
        let owed = capped(delta, iou.seq - last.settled_seq, p.per_call_cap);
        // Once the DID is frozen the bond pays nothing more, even in the grace period.
        let from_bond = if frozen_at.is_none() {
            owed
        } else {
            Uint128::zero()
        };
        if spent_today.saturating_add(owed) > p.daily_cap {
            (Some("over_daily_cap"), Uint128::zero(), from_bond, true)
        } else if owed > p.budget {
            (
                Some("insufficient_budget"),
                Uint128::zero(),
                from_bond,
                true,
            )
        } else if owed < delta {
            (Some("over_per_call_cap"), owed, Uint128::zero(), true)
        } else {
            (None, owed, Uint128::zero(), false)
        }
    };
    let closes = refusal.is_none() || strike;
    if closes {
        LEDGER.save(
            deps.storage,
            (id, &iou.payee),
            &PayeeLedger {
                settled_cumulative: iou.cumulative,
                settled_seq: iou.seq,
            },
        )?;
    }

    if refusal.is_none() || !pay.is_zero() {
        p.budget = p.budget.checked_sub(pay)?;
        p.spent_day = today;
        p.spent_today = spent_today.checked_add(pay)?;
        out.pay(&iou.payee, pay);
        out.events.push(
            Event::new("settled")
                .add_attribute("passport_id", id.to_string())
                .add_attribute("payee", iou.payee.as_str())
                .add_attribute("seq", iou.seq.to_string())
                .add_attribute("cumulative_amount", iou.cumulative)
                .add_attribute("paid", pay)
                .add_attribute("budget_remaining", p.budget),
        );
    }
    if let Some(reason) = refusal {
        out.events.push(
            Event::new("refused")
                .add_attribute("passport_id", id.to_string())
                .add_attribute("payee", iou.payee.as_str())
                .add_attribute("seq", iou.seq.to_string())
                .add_attribute("cumulative_amount", iou.cumulative)
                .add_attribute("reason", reason),
        );
        if strike {
            let recorded = out.strike(&mut deps, env.block.time, &p, reason)?;
            // One settlement slashes at most the payee's allowance and never more than the bond.
            let allowance = allowance_of(&p, &iou.payee).unwrap_or_default();
            let amount = owed_from_bond.min(allowance).min(p.bond);
            out.slash(&mut p, &iou.payee, amount)?;
            if recorded {
                out.frozen(&deps, &p)?;
            }
        }
    }
    PASSPORTS.save(deps.storage, id, &p)?;
    Ok(out
        .into_response("settle", &config.denom)
        .add_attribute("passport_id", id.to_string()))
}

fn report_equivocation(
    mut deps: DepsMut,
    env: Env,
    info: MessageInfo,
    first: SignedIou,
    second: SignedIou,
) -> Result<Response, ContractError> {
    no_funds(&info)?;
    let config = CONFIG.load(deps.storage)?;
    let id = first.passport_id.u64();
    let mut p = load_passport(deps.as_ref(), id)?;
    if second.passport_id != first.passport_id {
        return Err(ContractError::NotEquivocation);
    }
    let a = check_iou(deps.as_ref(), &env, &p, &first)?;
    let b = check_iou(deps.as_ref(), &env, &p, &second)?;
    if a.payee != b.payee || a.seq != b.seq || a.cumulative == b.cumulative {
        return Err(ContractError::NotEquivocation);
    }
    if REPORTED.has(deps.storage, (id, &a.payee, a.seq)) {
        return Err(ContractError::AlreadyReported);
    }
    REPORTED.save(deps.storage, (id, &a.payee, a.seq), &())?;

    let last = LEDGER
        .may_load(deps.storage, (id, &a.payee))?
        .unwrap_or_default();
    let highest = a.cumulative.max(b.cumulative);
    let allowance = allowance_of(&p, &a.payee);
    let unpaid = highest.saturating_sub(last.settled_cumulative);
    // What the agent owes the payee for the calls up to this seq, as settle would count it.
    let owed = match allowance {
        Some(_) => capped(
            unpaid,
            a.seq.saturating_sub(last.settled_seq),
            p.per_call_cap,
        ),
        None => Uint128::zero(),
    };
    let bond_before = p.bond;
    // Read before this report's own strike, so the report that causes a freeze still pays.
    // After the revoke grace period the bond pays nothing more, as settle refuses then too.
    let payable = did_record(deps.as_ref(), &p.owner_did)?.frozen_at.is_none()
        && !grace_over(p.revoked_at, env.block.time.seconds());
    let slash = if payable {
        owed.min(allowance.unwrap_or_default()).min(bond_before)
    } else {
        Uint128::zero()
    };
    // The reward is paid once per passport and only for a listed payee. It goes to whoever
    // reports, so the holder of a stolen agent key can collect it once by reporting its own
    // equivocation; spec/contract-api.json asks for this and it is raised with Lane B.
    let reward = if payable && allowance.is_some() && !p.reward_paid {
        bond_before
            .multiply_ratio(REPORTER_REWARD_PERCENT, 100u128)
            .min(bond_before - slash)
    } else {
        Uint128::zero()
    };
    if !reward.is_zero() {
        p.reward_paid = true;
    }
    // A report closes the payee's IOUs up to its seq only when it pays for them. One that pays
    // nothing (frozen DID, or after the revoke grace period) leaves them open, so a forged pair
    // at a high seq can't stop the payee settling its honest IOUs from the budget. A seq already
    // settled is closed already: moving the amount up to the higher of the pair would make the
    // payee's later, genuine IOUs look like they went backwards.
    if payable && a.seq > last.settled_seq {
        LEDGER.save(
            deps.storage,
            (id, &a.payee),
            &PayeeLedger {
                settled_cumulative: highest.max(last.settled_cumulative),
                settled_seq: a.seq.max(last.settled_seq),
            },
        )?;
    }

    let mut out = Outcome::new();
    let recorded = out.strike(&mut deps, env.block.time, &p, "equivocation")?;
    out.slash(&mut p, &a.payee, slash)?;
    out.slash(&mut p, &info.sender, reward)?;
    if recorded {
        out.frozen(&deps, &p)?;
    }
    PASSPORTS.save(deps.storage, id, &p)?;
    Ok(out
        .into_response("report_equivocation", &config.denom)
        .add_attribute("passport_id", id.to_string()))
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
