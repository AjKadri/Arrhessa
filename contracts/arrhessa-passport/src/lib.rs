//! Arrhessa passport contract (Lane A). The interface follows `spec/contract-api.json`
//! on the `spec` branch, which is still a draft.
//!
//! Built: create_passport (checked against the owner's ME ID), deposit, set_caps,
//! set_allowed, revoke, withdraw, settle, report_equivocation, migrate, and the passport,
//! verify, passport_by_did and config queries.

pub mod contract;
pub mod did;
pub mod error;
pub mod msg;
pub mod state;

pub use crate::error::ContractError;
