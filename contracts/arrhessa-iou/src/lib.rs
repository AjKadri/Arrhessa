//! The signed bytes and digest of an Arrhessa IOU, exactly as `spec/iou.md` defines them.
//!
//! The contract verifies the signature with `deps.api.secp256k1_verify(&digest, &sig, &pubkey)`.
//! That check ACCEPTS high-S signatures (cosmwasm-crypto normalises them), so the spec's
//! "verifiers must reject high-S" needs `is_low_s` as well. The tests check this crate
//! against `spec/vectors.json`.

use sha2::{Digest, Sha256};

pub const DOMAIN_TAG: &[u8] = b"ARRHESSA-IOU-v1";

/// The fields an IOU signs, in the order they are encoded.
pub struct IouFields<'a> {
    pub chain_id: &'a str,
    pub contract: &'a str,
    pub passport_id: u64,
    pub payee: &'a str,
    pub cumulative_amount: u128,
    pub seq: u64,
}

#[derive(Debug, PartialEq, Eq)]
pub enum EncodeError {
    /// A string is longer than 65535 bytes, so its length doesn't fit in a u16.
    TooLong(&'static str),
}

fn push_str(out: &mut Vec<u8>, field: &'static str, s: &str) -> Result<(), EncodeError> {
    let len = u16::try_from(s.len()).map_err(|_| EncodeError::TooLong(field))?;
    out.extend_from_slice(&len.to_be_bytes());
    out.extend_from_slice(s.as_bytes());
    Ok(())
}

/// The signed bytes. Strings are taken as given: no trimming, case folding or normalisation.
pub fn encode(f: &IouFields) -> Result<Vec<u8>, EncodeError> {
    let mut out = Vec::with_capacity(
        DOMAIN_TAG.len() + 6 + f.chain_id.len() + f.contract.len() + f.payee.len() + 32,
    );
    out.extend_from_slice(DOMAIN_TAG);
    push_str(&mut out, "chain_id", f.chain_id)?;
    push_str(&mut out, "contract", f.contract)?;
    out.extend_from_slice(&f.passport_id.to_be_bytes());
    push_str(&mut out, "payee", f.payee)?;
    out.extend_from_slice(&f.cumulative_amount.to_be_bytes());
    out.extend_from_slice(&f.seq.to_be_bytes());
    Ok(out)
}

/// sha256 of the signed bytes: the message hash itself, not hashed again.
pub fn digest(f: &IouFields) -> Result<[u8; 32], EncodeError> {
    Ok(Sha256::digest(encode(f)?).into())
}

/// Half the secp256k1 group order, big-endian. A signature's s must not exceed it.
const HALF_ORDER: [u8; 32] = [
    0x7f, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff,
    0x5d, 0x57, 0x6e, 0x73, 0x57, 0xa4, 0x50, 0x1d, 0xdf, 0xe9, 0x2f, 0x46, 0x68, 0x1b, 0x20, 0xa0,
];

/// True when `sig` is 64 bytes (r then s) and s is in the lower half of the group order.
pub fn is_low_s(sig: &[u8]) -> bool {
    sig.len() == 64 && sig[32..] <= HALF_ORDER[..]
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_string_over_65535_bytes_is_an_error_not_truncated() {
        let long = "a".repeat(65536);
        let f = IouFields {
            chain_id: "c",
            contract: &long,
            passport_id: 1,
            payee: "p",
            cumulative_amount: 1,
            seq: 1,
        };
        assert_eq!(encode(&f), Err(EncodeError::TooLong("contract")));
    }
}
