use cosmwasm_std::{OverflowError, StdError};
use thiserror::Error;

#[derive(Error, Debug, PartialEq)]
pub enum ContractError {
    #[error("{0}")]
    Std(#[from] StdError),

    #[error("{0}")]
    Overflow(#[from] OverflowError),

    #[error("only the passport's owner can do this")]
    NotOwner,

    #[error("passport {0} not found")]
    PassportNotFound(u64),

    #[error("no usable ME ID for the sender: {0}")]
    NoMeId(String),

    #[error("the sender's ME ID is not active")]
    MeIdNotActive,

    #[error("the sender's ME ID has KYC level {have}; this contract needs at least {need}")]
    KycTooLow { have: u8, need: u8 },

    #[error("the ME ID returned for the sender belongs to {0}")]
    MeIdAddressMismatch(String),

    #[error("the owner's DID is frozen")]
    DidFrozen,

    #[error("send exactly one coin of {denom}")]
    WrongFunds { denom: String },

    #[error("attached funds {sent} do not equal budget + bond = {expected}")]
    FundsMismatch { sent: String, expected: String },

    #[error("budget + bond must be more than zero")]
    NothingFunded,

    #[error("agent_pubkey must be a 33-byte compressed secp256k1 key")]
    BadPubkey,

    #[error("per_call_cap must be more than zero")]
    ZeroPerCallCap,

    #[error("daily_cap must be at least per_call_cap")]
    DailyCapBelowPerCallCap,

    #[error("payee {0} is listed twice")]
    DuplicatePayee(String),

    #[error("payee {0} has a zero allowance; leave it off the list instead")]
    ZeroAllowance(String),

    #[error("at most {0} payees per passport")]
    TooManyPayees(usize),

    #[error("the passport is revoked")]
    Revoked,

    #[error("the passport is frozen")]
    Frozen,

    #[error("the passport is not revoked")]
    NotRevoked,

    #[error("withdraw opens at {0} (seconds since the epoch), after the grace period")]
    GracePeriod(u64),

    #[error("already withdrawn")]
    AlreadyWithdrawn,
}
