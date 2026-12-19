//! ME ID lookup through ME Hub's x/did module.
//!
//! ME Hub allow-lists `/metaearth.did.Query/Did` for CosmWasm Stargate queries
//! (openmetaearth/me-hub, app/keepers/wasm_me_query.go). The request is the
//! protobuf `QueryDid { string address = 1; }`. wasmd 0.43 answers with the
//! proto-JSON of `QueryDidResponse { DidInfo info = 1; }`, so the reply is
//! read as raw bytes rather than through `querier.query::<T>`. A protobuf
//! fallback is kept in case a node returns the binary form.

use cosmwasm_schema::cw_serde;
use cosmwasm_std::{
    from_json, to_json_vec, Binary, ContractResult, Empty, QuerierWrapper, QueryRequest,
    SystemResult,
};
use serde::Deserialize;

pub const DID_QUERY_PATH: &str = "/metaearth.did.Query/Did";

/// What the passport contract needs from an ME ID.
#[cw_serde]
pub struct MeId {
    pub did: String,
    pub address: String,
    /// `DID_STATUS_ACTIVE`.
    pub active: bool,
    /// `KYC_LEVEL_*` as a number, 0 (none) to 5.
    pub kyc_level: u8,
}

/// The outcome of one lookup, with enough detail to judge the gate.
#[cw_serde]
pub enum Lookup {
    /// The chain answered and the answer parsed.
    Found { id: MeId, format: String },
    /// The module answered with an error, such as no ME ID for the address.
    /// wasmd redacts it to "codespace: <module>, code: <n>" before the contract sees it.
    ChainError { error: String },
    /// The chain refused the query itself (for example not allow-listed).
    SystemError { error: String },
    /// The chain answered but the bytes did not parse.
    Unparsed { raw: String },
}

/// `QueryDid { address }` as protobuf bytes.
pub fn encode_query_did(address: &str) -> Binary {
    let a = address.as_bytes();
    let mut out = Vec::with_capacity(a.len() + 3);
    out.push(0x0a); // field 1, wire type 2 (length-delimited)
    put_varint(&mut out, a.len() as u64);
    out.extend_from_slice(a);
    Binary::from(out)
}

/// The raw bytes the chain returns for a Did query, or the error text.
pub fn raw_lookup(querier: &QuerierWrapper<Empty>, address: &str) -> Result<Vec<u8>, Lookup> {
    let req: QueryRequest<Empty> = QueryRequest::Stargate {
        path: DID_QUERY_PATH.to_string(),
        data: encode_query_did(address),
    };
    let bin = to_json_vec(&req).map_err(|e| Lookup::SystemError {
        error: e.to_string(),
    })?;
    match querier.raw_query(&bin) {
        SystemResult::Ok(ContractResult::Ok(raw)) => Ok(raw.to_vec()),
        SystemResult::Ok(ContractResult::Err(error)) => Err(Lookup::ChainError { error }),
        SystemResult::Err(e) => Err(Lookup::SystemError {
            error: e.to_string(),
        }),
    }
}

pub fn lookup(querier: &QuerierWrapper<Empty>, address: &str) -> Lookup {
    match raw_lookup(querier, address) {
        Ok(raw) => match parse_response(&raw) {
            Some((id, format)) => Lookup::Found {
                id,
                format: format.to_string(),
            },
            None => Lookup::Unparsed {
                raw: String::from_utf8_lossy(&raw).into_owned(),
            },
        },
        Err(l) => l,
    }
}

pub fn parse_response(raw: &[u8]) -> Option<(MeId, &'static str)> {
    if let Some(id) = parse_json_names(raw) {
        return Some((id, "json"));
    }
    if let Some(id) = parse_json_numbers(raw) {
        return Some((id, "json-numeric-enums"));
    }
    parse_proto(raw).map(|id| (id, "protobuf"))
}

// ---------- proto-JSON, enums as names (what gogoproto jsonpb emits) ----------

#[derive(Deserialize)]
struct JsonNames {
    info: InfoNames,
}

#[derive(Deserialize)]
struct InfoNames {
    #[serde(default)]
    did: String,
    #[serde(default)]
    address: String,
    #[serde(default)]
    status: String,
    #[serde(default, rename = "kycLevel", alias = "kyc_level")]
    kyc_level: String,
}

fn parse_json_names(raw: &[u8]) -> Option<MeId> {
    let r: JsonNames = from_json(raw).ok()?;
    if r.info.did.is_empty() {
        return None;
    }
    Some(MeId {
        did: r.info.did,
        address: r.info.address,
        active: r.info.status.trim() == "DID_STATUS_ACTIVE",
        kyc_level: level_from_name(r.info.kyc_level.trim())?,
    })
}

fn level_from_name(s: &str) -> Option<u8> {
    Some(match s {
        "" | "KYC_LEVEL_NONE" => 0,
        "KYC_LEVEL_ONE" => 1,
        "KYC_LEVEL_TWO" => 2,
        "KYC_LEVEL_THREE" => 3,
        "KYC_LEVEL_FOUR" => 4,
        "KYC_LEVEL_FIVE" => 5,
        _ => return None,
    })
}

// ---------- proto-JSON, enums as numbers ----------

#[derive(Deserialize)]
struct JsonNumbers {
    info: InfoNumbers,
}

#[derive(Deserialize)]
struct InfoNumbers {
    #[serde(default)]
    did: String,
    #[serde(default)]
    address: String,
    #[serde(default)]
    status: u8,
    #[serde(default, rename = "kycLevel", alias = "kyc_level")]
    kyc_level: u8,
}

fn parse_json_numbers(raw: &[u8]) -> Option<MeId> {
    let r: JsonNumbers = from_json(raw).ok()?;
    if r.info.did.is_empty() || r.info.kyc_level > 5 {
        return None;
    }
    Some(MeId {
        did: r.info.did,
        address: r.info.address,
        active: r.info.status == 1,
        kyc_level: r.info.kyc_level,
    })
}

// ---------- protobuf: QueryDidResponse { DidInfo info = 1 } ----------

fn put_varint(out: &mut Vec<u8>, mut v: u64) {
    while v >= 0x80 {
        out.push((v as u8) | 0x80);
        v >>= 7;
    }
    out.push(v as u8);
}

fn get_varint(b: &[u8], i: &mut usize) -> Option<u64> {
    let mut v = 0u64;
    for shift in (0..64).step_by(7) {
        let byte = *b.get(*i)?;
        *i += 1;
        v |= u64::from(byte & 0x7f) << shift;
        if byte & 0x80 == 0 {
            return Some(v);
        }
    }
    None
}

enum Val<'a> {
    Varint(u64),
    Bytes(&'a [u8]),
}

fn fields(b: &[u8]) -> Option<Vec<(u64, Val<'_>)>> {
    let mut i = 0;
    let mut out = Vec::new();
    while i < b.len() {
        let key = get_varint(b, &mut i)?;
        match key & 7 {
            0 => out.push((key >> 3, Val::Varint(get_varint(b, &mut i)?))),
            2 => {
                let len = usize::try_from(get_varint(b, &mut i)?).ok()?;
                let end = i.checked_add(len)?;
                out.push((key >> 3, Val::Bytes(b.get(i..end)?)));
                i = end;
            }
            _ => return None,
        }
    }
    Some(out)
}

fn parse_proto(raw: &[u8]) -> Option<MeId> {
    let info = fields(raw)?.into_iter().find_map(|(f, v)| match (f, v) {
        (1, Val::Bytes(b)) => Some(b),
        _ => None,
    })?;
    let mut id = MeId {
        did: String::new(),
        address: String::new(),
        active: false,
        kyc_level: 0,
    };
    for (f, v) in fields(info)? {
        match (f, v) {
            (1, Val::Bytes(b)) => id.did = String::from_utf8(b.to_vec()).ok()?,
            (2, Val::Bytes(b)) => id.address = String::from_utf8(b.to_vec()).ok()?,
            (4, Val::Varint(v)) => id.active = v == 1,
            (6, Val::Varint(v)) if v <= 5 => id.kyc_level = v as u8,
            (6, Val::Varint(_)) => return None,
            _ => {}
        }
    }
    if id.did.is_empty() {
        None
    } else {
        Some(id)
    }
}
