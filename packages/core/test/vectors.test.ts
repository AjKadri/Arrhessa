import { readFileSync } from "node:fs";
import { secp256k1 } from "@noble/curves/secp256k1.js";
import { describe, expect, it } from "vitest";
import { digest, encodeIou, sign, verify, type IouFields } from "../src/index.ts";

interface Vector {
  name: string;
  inputs: Record<
    "chain_id" | "contract" | "passport_id" | "payee" | "cumulative_amount" | "seq",
    string
  >;
  encoded_hex: string;
  digest_hex: string;
  test_private_key_hex: string;
  signature_hex: string;
  pubkey_hex: string;
  valid: boolean;
}

const path = new URL("../../../spec/vectors.json", import.meta.url);
const { cases } = JSON.parse(readFileSync(path, "utf8")) as { cases: Vector[] };
const bytes = (hex: string) => new Uint8Array(Buffer.from(hex, "hex"));
const hex = (value: Uint8Array) => Buffer.from(value).toString("hex");

describe("spec/vectors.json", () => {
  it("has at least 8 cases", () => {
    expect(cases.length).toBeGreaterThanOrEqual(8);
  });

  it.each(cases)("$name", (vector) => {
    const { inputs } = vector;
    const fields: IouFields = {
      chainId: inputs.chain_id,
      contract: inputs.contract,
      passportId: BigInt(inputs.passport_id),
      payee: inputs.payee,
      cumulativeAmount: BigInt(inputs.cumulative_amount),
      seq: BigInt(inputs.seq),
    };
    expect(hex(encodeIou(fields))).toBe(vector.encoded_hex);
    expect(hex(digest(fields))).toBe(vector.digest_hex);
    expect(verify(fields, bytes(vector.signature_hex), bytes(vector.pubkey_hex))).toBe(
      vector.valid,
    );

    const key = bytes(vector.test_private_key_hex);
    expect(secp256k1.utils.isValidSecretKey(key)).toBe(true);
    if (vector.valid) {
      const signed = sign(fields, key);
      expect(hex(signed.signature)).toBe(vector.signature_hex);
      expect(hex(signed.pubkey)).toBe(vector.pubkey_hex);
    }
  });
});
