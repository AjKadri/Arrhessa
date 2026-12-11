//! Every case in spec/vectors.json, checked from Rust with the same secp256k1 check the chain runs.

use arrhessa_iou::{digest, encode, is_low_s, IouFields};
use serde_json::Value;
use std::path::PathBuf;

fn vectors() -> Value {
    let path = std::env::var_os("ARRHESSA_VECTORS")
        .map(PathBuf::from)
        .unwrap_or_else(|| {
            PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../spec/vectors.json")
        });
    let text = std::fs::read_to_string(&path).unwrap_or_else(|e| {
        panic!(
            "can't read {}: {e}. Merge the spec branch into lane-a, or set ARRHESSA_VECTORS",
            path.display()
        )
    });
    serde_json::from_str(&text).expect("vectors.json is not JSON")
}

fn s<'a>(v: &'a Value, k: &str) -> &'a str {
    v[k].as_str().unwrap_or_else(|| panic!("missing {k}"))
}

#[test]
fn all_spec_vectors_match() {
    let doc = vectors();
    let cases = doc["cases"].as_array().expect("no cases");
    assert!(!cases.is_empty());
    for case in cases {
        let name = s(case, "name");
        let i = &case["inputs"];
        let f = IouFields {
            chain_id: s(i, "chain_id"),
            contract: s(i, "contract"),
            passport_id: s(i, "passport_id").parse().unwrap(),
            payee: s(i, "payee"),
            cumulative_amount: s(i, "cumulative_amount").parse().unwrap(),
            seq: s(i, "seq").parse().unwrap(),
        };
        assert_eq!(
            hex::encode(encode(&f).unwrap()),
            s(case, "encoded_hex"),
            "{name}: encoded bytes"
        );
        let d = digest(&f).unwrap();
        assert_eq!(hex::encode(d), s(case, "digest_hex"), "{name}: digest");

        let sig = hex::decode(s(case, "signature_hex")).unwrap();
        let pubkey = hex::decode(s(case, "pubkey_hex")).unwrap();
        // The chain's check alone accepts high-S, so the contract must add is_low_s.
        let ok =
            is_low_s(&sig) && cosmwasm_crypto::secp256k1_verify(&d, &sig, &pubkey).unwrap_or(false);
        let want = case["valid"].as_bool().expect("missing valid");
        assert_eq!(ok, want, "{name}: signature check");
    }
}

#[test]
fn the_chains_check_alone_accepts_the_high_s_vector() {
    let doc = vectors();
    let case = doc["cases"]
        .as_array()
        .unwrap()
        .iter()
        .find(|c| s(c, "name") == "high_s_signature")
        .expect("no high_s_signature case");
    let i = &case["inputs"];
    let f = IouFields {
        chain_id: s(i, "chain_id"),
        contract: s(i, "contract"),
        passport_id: s(i, "passport_id").parse().unwrap(),
        payee: s(i, "payee"),
        cumulative_amount: s(i, "cumulative_amount").parse().unwrap(),
        seq: s(i, "seq").parse().unwrap(),
    };
    let sig = hex::decode(s(case, "signature_hex")).unwrap();
    let pubkey = hex::decode(s(case, "pubkey_hex")).unwrap();
    assert!(cosmwasm_crypto::secp256k1_verify(&digest(&f).unwrap(), &sig, &pubkey).unwrap());
    assert!(!is_low_s(&sig));
}
