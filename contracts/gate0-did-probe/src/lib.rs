//! Gate 0 probe for Arrhessa (Lane A, task A1).
//!
//! Answers one question before the passport contract is built: can a CosmWasm
//! contract on ME Hub read an address's ME ID (DID, status, KYC level) through
//! the `/metaearth.did.Query/Did` Stargate query, from both a query and an
//! execute? `create_passport` resolves the owner's DID inside an execute, so
//! both contexts matter.
//!
//! The probe never hides a chain error: when the lookup fails it returns the
//! chain's own error text, so a failed gate says why it failed.

pub mod contract;
pub mod did;
pub mod msg;

#[cfg(test)]
mod tests;
