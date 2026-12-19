//! The owner's ME ID, read through ME Hub's x/did Stargate query.
//!
//! Same request and parsing as `contracts/gate0-did-probe`, which passed Gate 0 on
//! `mechain_400-1` (code id 128): the chain answers with the proto-JSON of
//! `QueryDidResponse { DidInfo info = 1 }`, enums as names (`DID_STATUS_ACTIVE`,
//! `KYC_LEVEL_ONE`). An address with no ME ID comes back as the redacted module error
//! "codespace: did, code: 111". The numeric-enum and protobuf forms are kept as fallbacks.

use cosmwasm_std::{
    from_json, to_json_vec, Binary, ContractResult, Empty, QuerierWrapper, QueryRequest,
    SystemResult,
};
use serde::Deserialize;

pub const DID_QUERY_PATH: &str = "/metaearth.did.Query/Did";

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MeId {
    pub did: String,
    pub address: String,
    /// `DID_STATUS_ACTIVE`.
    pub active: bool,
    /// `KYC_LEVEL_*` as a number, 0 (none) to 5.
    pub kyc_level: u8,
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

/// Looks up an address's ME ID. `Err` carries the chain's error text, or says the reply
/// could not be read.
pub fn lookup(querier: &QuerierWrapper<Empty>, address: &str) -> Result<MeId, String> {
    let req: QueryRequest<Empty> = QueryRequest::Stargate {
        path: DID_QUERY_PATH.to_string(),
        data: encode_query_did(address),
    };
    let bin = to_json_vec(&req).map_err(|e| e.to_string())?;
    let raw = match querier.raw_query(&bin) {
        SystemResult::Ok(ContractResult::Ok(raw)) => raw,
        SystemResult::Ok(ContractResult::Err(e)) => return Err(e),
        SystemResult::Err(e) => return Err(e.to_string()),
    };
    parse_response(&raw).ok_or_else(|| "unreadable ME ID reply".to_string())
}

pub fn parse_response(raw: &[u8]) -> Option<MeId> {
    parse_json_names(raw)
        .or_else(|| parse_json_numbers(raw))
        .or_else(|| parse_proto(raw))
}

// ---------- proto-JSON, enums as names (what ME Hub returns) ----------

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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_the_format_gate0_recorded() {
        let raw = br#"{"info":{"did":"2612116569891","address":"me1abc","pubkey":"","status":"DID_STATUS_ACTIVE","regionId":"","kycLevel":"KYC_LEVEL_ONE","sub_account":""}}"#;
        assert_eq!(
            parse_response(raw),
            Some(MeId {
                did: "2612116569891".into(),
                address: "me1abc".into(),
                active: true,
                kyc_level: 1
            })
        );
    }

    #[test]
    fn unknown_kyc_name_is_unreadable() {
        let raw = br#"{"info":{"did":"1","address":"me1abc","status":"DID_STATUS_ACTIVE","kycLevel":"KYC_LEVEL_NINE"}}"#;
        assert_eq!(parse_response(raw), None);
    }
}
