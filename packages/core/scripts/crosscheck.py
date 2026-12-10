#!/usr/bin/env python3
"""Independent check of spec/vectors.json, written from spec/iou.md without the TS code.

Rebuilds the bytes and digest with struct and hashlib, and checks each signature with
OpenSSL plus the low-S rule. Exits non-zero on any disagreement.
"""
import base64, hashlib, json, os, struct, subprocess, sys, tempfile

ORDER = 0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEBAAEDCE6AF48A03BBFD25E8CD0364141


def string(value):
    raw = value.encode("utf-8")
    return struct.pack(">H", len(raw)) + raw


def encode(i):
    amount = int(i["cumulative_amount"])
    return (
        b"ARRHESSA-IOU-v1"
        + string(i["chain_id"])
        + string(i["contract"])
        + struct.pack(">Q", int(i["passport_id"]))
        + string(i["payee"])
        + struct.pack(">QQ", amount >> 64, amount & (2**64 - 1))
        + struct.pack(">Q", int(i["seq"]))
    )


def der_int(n):
    raw = n.to_bytes(n.bit_length() // 8 + 1, "big")
    return b"\x02" + bytes([len(raw)]) + raw


def openssl_verify(digest, signature, pubkey):
    r, s = (int.from_bytes(signature[k : k + 32], "big") for k in (0, 32))
    body = der_int(r) + der_int(s)
    # SubjectPublicKeyInfo prefix for a compressed secp256k1 key.
    spki = bytes.fromhex("3036301006072a8648ce3d020106052b8104000a032200") + pubkey
    pem = "-----BEGIN PUBLIC KEY-----\n%s-----END PUBLIC KEY-----\n" % base64.encodebytes(spki).decode()
    with tempfile.TemporaryDirectory() as d:
        for name, data in (("k", pem.encode()), ("h", digest), ("s", b"\x30" + bytes([len(body)]) + body)):
            with open(os.path.join(d, name), "wb") as f:
                f.write(data)
        run = subprocess.run(
            ["openssl", "pkeyutl", "-verify", "-pubin", "-inkey", "k", "-in", "h", "-sigfile", "s"],
            cwd=d, capture_output=True, text=True,
        )
    return run.returncode == 0 and "Success" in run.stdout, s


path = os.path.join(os.path.dirname(__file__), "../../../spec/vectors.json")
with open(path, encoding="utf-8") as f:
    cases = json.load(f)["cases"]

failed = 0
for case in cases:
    encoded = encode(case["inputs"])
    digest = hashlib.sha256(encoded).digest()
    ok_sig, s = openssl_verify(digest, bytes.fromhex(case["signature_hex"]), bytes.fromhex(case["pubkey_hex"]))
    checks = {
        "bytes": encoded.hex() == case["encoded_hex"],
        "digest": digest.hex() == case["digest_hex"],
        "verify": (ok_sig and s <= ORDER // 2) == case["valid"],
    }
    failed += not all(checks.values())
    print(
        "%-28s digest %s  %s  valid=%s"
        % (case["name"], digest.hex(), " ".join("%s:%s" % (k, "ok" if v else "MISMATCH") for k, v in checks.items()), case["valid"])
    )
print("%d cases, %d mismatched" % (len(cases), failed))
sys.exit(1 if failed else 0)
