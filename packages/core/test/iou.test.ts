import { secp256k1 } from "@noble/curves/secp256k1.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { describe, expect, it } from "vitest";
import {
  decodeIouHeader,
  digest,
  encodeIou,
  encodeIouHeader,
  sign,
  U128_MAX,
  U64_MAX,
  verify,
  type IouFields,
} from "../src/index.ts";

// TEST KEYS ONLY.
const key = new Uint8Array(32).fill(1);
const otherKey = new Uint8Array(32).fill(2);

const fields: IouFields = {
  chainId: "c",
  contract: "k",
  passportId: 1n,
  payee: "é",
  cumulativeAmount: 258n,
  seq: 2n,
};

describe("encodeIou", () => {
  it("lays out the bytes as spec/iou.md says", () => {
    const expected = [
      Buffer.from("ARRHESSA-IOU-v1").toString("hex"),
      "000163", // chain_id
      "00016b", // contract
      "0000000000000001", // passport_id
      "0002c3a9", // payee, length in bytes
      "00000000000000000000000000000102", // cumulative_amount
      "0000000000000002", // seq
    ].join("");
    expect(Buffer.from(encodeIou(fields)).toString("hex")).toBe(expected);
  });

  it("accepts the largest values", () => {
    expect(() =>
      encodeIou({ ...fields, passportId: U64_MAX, cumulativeAmount: U128_MAX, seq: U64_MAX }),
    ).not.toThrow();
  });

  it.each([
    ["amount above u128", { cumulativeAmount: U128_MAX + 1n }],
    ["negative amount", { cumulativeAmount: -1n }],
    ["seq above u64", { seq: U64_MAX + 1n }],
    ["passport id above u64", { passportId: U64_MAX + 1n }],
    ["string above 65535 bytes", { payee: "a".repeat(65536) }],
    ["lone surrogate", { payee: "\ud800" }],
  ])("rejects %s", (_name, change) => {
    expect(() => encodeIou({ ...fields, ...change })).toThrow(RangeError);
  });

  it("rejects a number where a bigint is required", () => {
    expect(() => encodeIou({ ...fields, seq: 2 as unknown as bigint })).toThrow(TypeError);
  });
});

describe("digest", () => {
  it("is the sha256 of the encoded bytes", () => {
    expect(digest(fields)).toEqual(sha256(encodeIou(fields)));
  });
});

describe("sign and verify", () => {
  const { signature, pubkey } = sign(fields, key);

  it("round-trips with a compact low-S signature and compressed pubkey", () => {
    expect(signature).toHaveLength(64);
    expect(pubkey).toHaveLength(33);
    expect(secp256k1.Signature.fromBytes(signature, "compact").hasHighS()).toBe(false);
    expect(verify(fields, signature, pubkey)).toBe(true);
  });

  it("rejects the high-S form of a valid signature", () => {
    const { r, s } = secp256k1.Signature.fromBytes(signature, "compact");
    const high = new secp256k1.Signature(r, secp256k1.Point.Fn.ORDER - s).toBytes("compact");
    // Mathematically valid, so only the low-S rule rejects it.
    expect(secp256k1.verify(high, digest(fields), pubkey, { prehash: false, lowS: false })).toBe(
      true,
    );
    expect(verify(fields, high, pubkey)).toBe(false);
  });

  it("rejects a wrong pubkey", () => {
    expect(verify(fields, signature, sign(fields, otherKey).pubkey)).toBe(false);
  });

  it.each<[keyof IouFields, Partial<IouFields>]>([
    ["chainId", { chainId: "d" }],
    ["contract", { contract: "l" }],
    ["passportId", { passportId: 2n }],
    ["payee", { payee: "e" }],
    ["cumulativeAmount", { cumulativeAmount: 259n }],
    ["seq", { seq: 3n }],
  ])("rejects a changed %s", (_name, change) => {
    expect(verify({ ...fields, ...change }, signature, pubkey)).toBe(false);
  });

  it("returns false for malformed signature or pubkey bytes", () => {
    expect(verify(fields, signature.slice(1), pubkey)).toBe(false);
    expect(verify(fields, signature, new Uint8Array(33))).toBe(false);
    expect(verify(fields, new Uint8Array(64), pubkey)).toBe(false);
  });
});

describe("X-IOU header", () => {
  const { chainId, contract, passportId, payee, seq } = fields;
  const header = {
    chainId,
    contract,
    passportId,
    payee,
    seq,
    cumulativeAmount: U128_MAX,
    ...sign(fields, key),
  };
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64");
  const json = JSON.parse(
    Buffer.from(encodeIouHeader(header), "base64").toString("utf8"),
  ) as Record<string, unknown>;

  it("round-trips, including unicode and u128 max", () => {
    expect(decodeIouHeader(encodeIouHeader(header))).toEqual(header);
  });

  it("uses snake_case names and decimal strings", () => {
    expect(json).toMatchObject({ passport_id: "1", cumulative_amount: U128_MAX.toString() });
  });

  it("refuses to encode out-of-range values", () => {
    expect(() => encodeIouHeader({ ...header, seq: U64_MAX + 1n })).toThrow(RangeError);
    expect(() => encodeIouHeader({ ...header, signature: new Uint8Array(63) })).toThrow();
  });

  it.each([
    ["not base64", "%%%"],
    ["unpadded base64", Buffer.from("{}").toString("base64").replace(/=+$/, "")],
    ["not JSON", Buffer.from("nope").toString("base64")],
    ["null", encode(null)],
    ["a missing field", encode({ ...json, seq: undefined })],
    ["a numeric seq", encode({ ...json, seq: 2 })],
    ["a leading zero", encode({ ...json, seq: "02" })],
    ["an amount above u128", encode({ ...json, cumulative_amount: (U128_MAX + 1n).toString() })],
    ["a short pubkey", encode({ ...json, pubkey: "AAAA" })],
  ])("rejects %s", (_name, value) => {
    expect(() => decodeIouHeader(value)).toThrow();
  });
});
