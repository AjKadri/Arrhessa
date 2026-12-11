//! Local tests with a stand-in for ME Hub's Stargate querier.
//!
//! cw-multi-test and the mock querier can't run the real x/did module, so these
//! tests only prove the contract's side: the request bytes, the parsing of each
//! reply format, and that errors come back as text rather than a panic. The
//! chain side is proved on testnet by scripts/gate0.

use std::marker::PhantomData;

use cosmwasm_std::testing::{mock_env, mock_info, MockApi, MockQuerier, MockStorage};
use cosmwasm_std::{
    from_json, Binary, ContractResult, Empty, OwnedDeps, Querier, QuerierResult, QueryRequest,
    SystemError, SystemResult,
};

use crate::contract::{execute, instantiate, query};
use crate::did::{encode_query_did, parse_response, Lookup, MeId, DID_QUERY_PATH};
use crate::msg::{ExecuteMsg, InstantiateMsg, LastCheck, QueryMsg, RawResponse};

const OWNER: &str = "me1owner0000000000000000000000000000000000";
const NOBODY: &str = "me1nobody000000000000000000000000000000000";

/// The proto-JSON shape ME Hub's REST API returns for /metaearth/did/did.
fn json_reply(address: &str) -> Vec<u8> {
    format!(
        r#"{{"info":{{"did":"0000000000042","address":"{address}","pubkey":"","status":"DID_STATUS_ACTIVE","regionId":"","kycLevel":"KYC_LEVEL_TWO","sub_account":""}}}}"#
    )
    .into_bytes()
}

#[derive(Clone, Copy)]
enum Mode {
    Json,
    JsonNumeric,
    Protobuf,
    NotAllowListed,
}

struct MeHubQuerier {
    base: MockQuerier,
    mode: Mode,
}

impl Querier for MeHubQuerier {
    fn raw_query(&self, bin_request: &[u8]) -> QuerierResult {
        let req: QueryRequest<Empty> = match from_json(bin_request) {
            Ok(r) => r,
            Err(e) => {
                return SystemResult::Err(SystemError::InvalidRequest {
                    error: e.to_string(),
                    request: bin_request.into(),
                })
            }
        };
        let QueryRequest::Stargate { path, data } = req else {
            return self.base.raw_query(bin_request);
        };
        if let Mode::NotAllowListed = self.mode {
            return SystemResult::Err(SystemError::UnsupportedRequest {
                kind: format!("'{path}' path is not allowed from the contract"),
            });
        }
        assert_eq!(path, DID_QUERY_PATH);
        // QueryDid { address = 1 }: 0x0a, length, address bytes.
        assert_eq!(data[0], 0x0a);
        let address = std::str::from_utf8(&data[2..]).unwrap().to_string();
        if address != OWNER {
            // wasmd redacts module errors to their codespace and code before the contract sees them.
            return SystemResult::Ok(ContractResult::Err(
                "codespace: did, code: 1100".to_string(),
            ));
        }
        let reply = match self.mode {
            Mode::Json => json_reply(&address),
            Mode::JsonNumeric => format!(r#"{{"info":{{"did":"0000000000042","address":"{address}","status":1,"kycLevel":2}}}}"#).into_bytes(),
            Mode::Protobuf => proto_reply(&address),
            Mode::NotAllowListed => unreachable!(),
        };
        SystemResult::Ok(ContractResult::Ok(Binary::from(reply)))
    }
}

fn proto_reply(address: &str) -> Vec<u8> {
    let mut info = Vec::new();
    for (field, s) in [(1u8, "0000000000042"), (2, address)] {
        info.push(field << 3 | 2);
        info.push(s.len() as u8);
        info.extend_from_slice(s.as_bytes());
    }
    info.extend_from_slice(&[4 << 3, 1, 6 << 3, 2]); // status = ACTIVE, kycLevel = TWO
    let mut out = vec![1 << 3 | 2, info.len() as u8];
    out.extend(info);
    out
}

fn deps(mode: Mode) -> OwnedDeps<MockStorage, MockApi, MeHubQuerier> {
    let mut d = OwnedDeps {
        storage: MockStorage::default(),
        api: MockApi::default(),
        querier: MeHubQuerier {
            base: MockQuerier::default(),
            mode,
        },
        custom_query_type: PhantomData,
    };
    instantiate(
        d.as_mut(),
        mock_env(),
        mock_info(OWNER, &[]),
        InstantiateMsg {},
    )
    .unwrap();
    d
}

fn me_id(d: &OwnedDeps<MockStorage, MockApi, MeHubQuerier>, address: &str) -> Lookup {
    from_json(
        query(
            d.as_ref(),
            mock_env(),
            QueryMsg::MeId {
                address: address.into(),
            },
        )
        .unwrap(),
    )
    .unwrap()
}

fn expected() -> MeId {
    MeId {
        did: "0000000000042".into(),
        address: OWNER.into(),
        active: true,
        kyc_level: 2,
    }
}

#[test]
fn encodes_the_request_as_protobuf() {
    assert_eq!(encode_query_did("me1abc").as_slice(), b"\x0a\x06me1abc");
    // A 200-byte address needs a two-byte length varint.
    let long = "a".repeat(200);
    assert_eq!(
        &encode_query_did(&long).as_slice()[..3],
        &[0x0a, 0xc8, 0x01]
    );
}

#[test]
fn reads_an_me_id_from_a_query() {
    for (mode, format) in [
        (Mode::Json, "json"),
        (Mode::JsonNumeric, "json-numeric-enums"),
        (Mode::Protobuf, "protobuf"),
    ] {
        assert_eq!(
            me_id(&deps(mode), OWNER),
            Lookup::Found {
                id: expected(),
                format: format.into()
            }
        );
    }
}

#[test]
fn reads_the_senders_me_id_from_an_execute() {
    let mut d = deps(Mode::Json);
    let res = execute(
        d.as_mut(),
        mock_env(),
        mock_info(OWNER, &[]),
        ExecuteMsg::CheckMe {},
    )
    .unwrap();
    let attr = |k: &str| {
        res.attributes
            .iter()
            .find(|a| a.key == k)
            .map(|a| a.value.clone())
    };
    assert_eq!(attr("outcome").as_deref(), Some("found"));
    assert_eq!(attr("did").as_deref(), Some("0000000000042"));
    assert_eq!(attr("active").as_deref(), Some("true"));
    assert_eq!(attr("kyc_level").as_deref(), Some("2"));

    let last: Option<LastCheck> =
        from_json(query(d.as_ref(), mock_env(), QueryMsg::LastCheck {}).unwrap()).unwrap();
    let last = last.unwrap();
    assert_eq!(last.sender, OWNER);
    assert_eq!(
        last.result,
        Lookup::Found {
            id: expected(),
            format: "json".into()
        }
    );
}

#[test]
fn an_address_without_an_me_id_is_reported_not_panicked() {
    let d = deps(Mode::Json);
    match me_id(&d, NOBODY) {
        Lookup::ChainError { error } => assert!(error.starts_with("codespace:")),
        other => panic!("unexpected {other:?}"),
    }
    let mut d = deps(Mode::Json);
    let res = execute(
        d.as_mut(),
        mock_env(),
        mock_info(NOBODY, &[]),
        ExecuteMsg::CheckMe {},
    )
    .unwrap();
    assert!(res
        .attributes
        .iter()
        .any(|a| a.key == "outcome" && a.value == "chain_error"));
}

#[test]
fn a_query_the_chain_refuses_is_reported_with_its_reason() {
    match me_id(&deps(Mode::NotAllowListed), OWNER) {
        Lookup::SystemError { error } => assert!(error.contains("not allowed")),
        other => panic!("unexpected {other:?}"),
    }
}

#[test]
fn raw_returns_the_bytes_as_text() {
    let d = deps(Mode::Json);
    let r: RawResponse = from_json(
        query(
            d.as_ref(),
            mock_env(),
            QueryMsg::Raw {
                address: OWNER.into(),
            },
        )
        .unwrap(),
    )
    .unwrap();
    assert!(r.ok);
    assert_eq!(r.text.as_bytes(), json_reply(OWNER).as_slice());
}

#[test]
fn inactive_ids_and_unknown_levels_are_not_misread() {
    let inactive = json_reply(OWNER);
    let inactive = String::from_utf8(inactive)
        .unwrap()
        .replace("DID_STATUS_ACTIVE", "DID_STATUS_INACTIVE");
    let (id, _) = parse_response(inactive.as_bytes()).unwrap();
    assert!(!id.active);
    let unknown = String::from_utf8(json_reply(OWNER))
        .unwrap()
        .replace("KYC_LEVEL_TWO", "KYC_LEVEL_NINE");
    assert!(parse_response(unknown.as_bytes()).is_none());
    assert!(parse_response(b"not a reply").is_none());
}
