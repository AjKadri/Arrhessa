use cosmwasm_schema::{cw_serde, QueryResponses};
use cosmwasm_std::{Binary, Uint128, Uint64};

#[cw_serde]
pub struct InstantiateMsg {
    /// The coin passports are funded in, read from the chain at deploy time (MEC's base denom).
    pub denom: String,
    /// The lowest ME ID KYC level create_passport accepts. Default 0: any active ME ID.
    /// Faucet test IDs are level 1.
    pub min_kyc_level: Option<u8>,
}

#[cw_serde]
pub struct MigrateMsg {}

#[cw_serde]
pub struct PayeeAllowance {
    pub payee: String,
    /// The most unsettled credit this payee should extend. Not reserved from the budget.
    pub allowance: Uint128,
}

#[cw_serde]
pub enum Target {
    Budget,
    Bond,
}

#[cw_serde]
pub enum ExecuteMsg {
    /// Attached funds must equal budget + bond. The owner is the sender; the contract
    /// resolves the owner's DID.
    CreatePassport {
        agent_pubkey: Binary,
        budget: Uint128,
        bond: Uint128,
        per_call_cap: Uint128,
        daily_cap: Uint128,
        allowed: Vec<PayeeAllowance>,
    },
    /// Adds the attached funds to the budget or the bond. Anyone may top up an active passport.
    Deposit { passport_id: Uint64, target: Target },
    /// Owner only.
    SetCaps {
        passport_id: Uint64,
        per_call_cap: Uint128,
        daily_cap: Uint128,
    },
    /// Owner only. Replaces the list.
    SetAllowed {
        passport_id: Uint64,
        allowed: Vec<PayeeAllowance>,
    },
    /// Owner only.
    Revoke { passport_id: Uint64 },
    /// Owner only, once the grace period after revoke (and after a freeze, if any) has passed.
    /// Returns the remaining budget and bond.
    Withdraw { passport_id: Uint64 },
}

#[cw_serde]
#[derive(QueryResponses)]
pub enum QueryMsg {
    #[returns(VerifyResponse)]
    Verify { passport_id: Uint64, payee: String },
    #[returns(Passport)]
    Passport { passport_id: Uint64 },
    #[returns(PassportByDidResponse)]
    PassportByDid { did: String },
    #[returns(ConfigResponse)]
    Config {},
}

#[cw_serde]
pub enum Status {
    Active,
    Revoked,
    Frozen,
}

/// The `Passport` object of spec/contract-api.json.
#[cw_serde]
pub struct Passport {
    pub passport_id: Uint64,
    pub owner: String,
    pub owner_did: String,
    pub kyc_level: String,
    pub agent_pubkey: Binary,
    pub status: Status,
    pub budget_remaining: Uint128,
    pub bond: Uint128,
    pub per_call_cap: Uint128,
    pub daily_cap: Uint128,
    pub spent_today: Uint128,
    pub allowed: Vec<PayeeAllowance>,
    pub strikes: u32,
}

#[cw_serde]
pub struct VerifyResponse {
    pub passport: Passport,
    pub payee_allowed: bool,
    pub settled_cumulative: Uint128,
    pub settled_seq: Uint64,
    pub payee_allowance: Uint128,
}

#[cw_serde]
pub struct PassportByDidResponse {
    pub did: String,
    pub strikes: u32,
    pub passports: Vec<Passport>,
}

#[cw_serde]
pub struct ConfigResponse {
    pub denom: String,
    pub min_kyc_level: u8,
    pub grace_seconds: u64,
    pub freeze_at_strikes: u32,
    pub max_payees: u32,
}
