//! Arrhessa passport contract (Lane A). The interface follows `spec/contract-api.json`
//! on the `spec` branch, which is still a draft.
//!
//! Built so far: create_passport (checked against the owner's ME ID), deposit, set_caps,
//! set_allowed, revoke, withdraw, and the passport, verify and passport_by_did queries.
//! Not built yet: settle and report_equivocation.

pub mod contract;
pub mod did;
pub mod error;
pub mod msg;
pub mod state;

pub use crate::error::ContractError;
