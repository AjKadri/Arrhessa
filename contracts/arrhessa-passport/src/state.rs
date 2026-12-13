use cosmwasm_schema::cw_serde;
use cosmwasm_std::{Addr, Binary, Timestamp, Uint128};
use cw_storage_plus::{Item, Map};

/// Settles keep paying for this long after revoke or freeze, and withdraw opens after it.
pub const GRACE_SECONDS: u64 = 600;
/// The strike that freezes the owner's DID.
pub const FREEZE_AT_STRIKES: u32 = 3;
pub const MAX_PAYEES: usize = 32;
pub const SECONDS_PER_DAY: u64 = 86_400;

#[cw_serde]
pub struct Config {
    pub denom: String,
    pub min_kyc_level: u8,
}

#[cw_serde]
pub struct Allowance {
    pub payee: Addr,
    pub allowance: Uint128,
}

#[cw_serde]
pub struct PassportState {
    pub id: u64,
    pub owner: Addr,
    pub owner_did: String,
    pub kyc_level: u8,
    pub agent_pubkey: Binary,
    pub budget: Uint128,
    pub bond: Uint128,
    pub per_call_cap: Uint128,
    pub daily_cap: Uint128,
    /// Paid from the budget on `spent_day` (UTC day number); counts as zero on any other day.
    pub spent_today: Uint128,
    pub spent_day: u64,
    pub allowed: Vec<Allowance>,
    pub revoked_at: Option<Timestamp>,
    pub withdrawn: bool,
    pub created_at: Timestamp,
    /// The reporter reward for an equivocation is paid once per passport.
    #[serde(default)]
    pub reward_paid: bool,
}

/// Strikes and freezes belong to the owner's DID, across all of its passports.
#[cw_serde]
#[derive(Default)]
pub struct DidRecord {
    pub strikes: u32,
    pub frozen_at: Option<Timestamp>,
}

/// What has been settled so far for one (passport, payee). Written by settle and by
/// report_equivocation; an IOU at or below `settled_seq` is never processed again.
#[cw_serde]
#[derive(Default)]
pub struct PayeeLedger {
    pub settled_cumulative: Uint128,
    pub settled_seq: u64,
}

pub const CONFIG: Item<Config> = Item::new("config");
pub const NEXT_ID: Item<u64> = Item::new("next_id");
pub const PASSPORTS: Map<u64, PassportState> = Map::new("passports");
pub const DIDS: Map<&str, DidRecord> = Map::new("dids");
/// (owner DID, passport id) for passport_by_did.
pub const DID_PASSPORTS: Map<(&str, u64), ()> = Map::new("did_passports");
pub const LEDGER: Map<(u64, &Addr), PayeeLedger> = Map::new("ledger");
/// (passport id, payee, seq) of every equivocation already reported.
pub const REPORTED: Map<(u64, &Addr, u64), ()> = Map::new("reported");
/// Share of the bond (before the payee's slash) paid to the first reporter of a listed payee's
/// equivocation.
pub const REPORTER_REWARD_PERCENT: u128 = 10;
