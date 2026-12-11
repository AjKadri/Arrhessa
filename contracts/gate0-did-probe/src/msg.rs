use cosmwasm_schema::{cw_serde, QueryResponses};

use crate::did::Lookup;

#[cw_serde]
pub struct InstantiateMsg {}

#[cw_serde]
pub enum ExecuteMsg {
    /// Looks up the sender's ME ID inside an execute, stores the result and
    /// emits it as event attributes.
    CheckMe {},
}

#[cw_serde]
#[derive(QueryResponses)]
pub enum QueryMsg {
    /// Looks up any address's ME ID inside a query.
    #[returns(Lookup)]
    MeId { address: String },
    /// The exact bytes the chain returned, as text, for checking the format.
    #[returns(RawResponse)]
    Raw { address: String },
    /// The result of the last `check_me`.
    #[returns(Option<LastCheck>)]
    LastCheck {},
}

#[cw_serde]
pub struct RawResponse {
    pub ok: bool,
    pub text: String,
}

#[cw_serde]
pub struct LastCheck {
    pub sender: String,
    pub height: u64,
    pub result: Lookup,
}
