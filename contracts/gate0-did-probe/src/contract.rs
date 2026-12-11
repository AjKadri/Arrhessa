#[cfg(not(feature = "library"))]
use cosmwasm_std::entry_point;
use cosmwasm_std::{to_json_binary, Binary, Deps, DepsMut, Env, MessageInfo, Response, StdResult};
use cw_storage_plus::Item;

use crate::did::{lookup, raw_lookup, Lookup};
use crate::msg::{ExecuteMsg, InstantiateMsg, LastCheck, QueryMsg, RawResponse};

const LAST: Item<LastCheck> = Item::new("last");

#[cfg_attr(not(feature = "library"), entry_point)]
pub fn instantiate(
    _deps: DepsMut,
    _env: Env,
    _info: MessageInfo,
    _msg: InstantiateMsg,
) -> StdResult<Response> {
    Ok(Response::new()
        .add_attribute("action", "instantiate")
        .add_attribute("probe", "gate0-did"))
}

#[cfg_attr(not(feature = "library"), entry_point)]
pub fn execute(deps: DepsMut, env: Env, info: MessageInfo, msg: ExecuteMsg) -> StdResult<Response> {
    match msg {
        ExecuteMsg::CheckMe {} => {
            let result = lookup(&deps.querier, info.sender.as_str());
            let mut res = Response::new()
                .add_attribute("action", "check_me")
                .add_attribute("sender", info.sender.as_str());
            res = match &result {
                Lookup::Found { id, format } => res
                    .add_attribute("outcome", "found")
                    .add_attribute("did", &id.did)
                    .add_attribute("active", id.active.to_string())
                    .add_attribute("kyc_level", id.kyc_level.to_string())
                    .add_attribute("format", format),
                Lookup::ChainError { error } => res
                    .add_attribute("outcome", "chain_error")
                    .add_attribute("error", error),
                Lookup::SystemError { error } => res
                    .add_attribute("outcome", "system_error")
                    .add_attribute("error", error),
                Lookup::Unparsed { raw } => res
                    .add_attribute("outcome", "unparsed")
                    .add_attribute("raw", raw),
            };
            LAST.save(
                deps.storage,
                &LastCheck {
                    sender: info.sender.into_string(),
                    height: env.block.height,
                    result,
                },
            )?;
            Ok(res)
        }
    }
}

#[cfg_attr(not(feature = "library"), entry_point)]
pub fn query(deps: Deps, _env: Env, msg: QueryMsg) -> StdResult<Binary> {
    match msg {
        QueryMsg::MeId { address } => to_json_binary(&lookup(&deps.querier, &address)),
        QueryMsg::Raw { address } => {
            let r = match raw_lookup(&deps.querier, &address) {
                Ok(raw) => RawResponse {
                    ok: true,
                    text: String::from_utf8_lossy(&raw).into_owned(),
                },
                Err(Lookup::ChainError { error }) | Err(Lookup::SystemError { error }) => {
                    RawResponse {
                        ok: false,
                        text: error,
                    }
                }
                Err(other) => RawResponse {
                    ok: false,
                    text: format!("{other:?}"),
                },
            };
            to_json_binary(&r)
        }
        QueryMsg::LastCheck {} => to_json_binary(&LAST.may_load(deps.storage)?),
    }
}
