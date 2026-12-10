import { secp256k1 } from "@noble/curves/secp256k1.js";
import { sha256 } from "@noble/hashes/sha2.js";

export const DOMAIN_TAG = "ARRHESSA-IOU-v1";
export const U64_MAX = (1n << 64n) - 1n;
export const U128_MAX = (1n << 128n) - 1n;

export interface IouFields {
  chainId: string;
  contract: string;
  passportId: bigint;
  payee: string;
  /** Total owed to this payee, in base units (MEC has 8 decimals). */
  cumulativeAmount: bigint;
  seq: bigint;
}

export interface IouSignature {
  /** 64-byte compact r‖s, low-S. */
  signature: Uint8Array;
  /** 33-byte compressed secp256k1 public key. */
  pubkey: Uint8Array;
}

const utf8 = new TextEncoder();

export function assertUint(name: string, value: bigint, max: bigint): void {
  if (typeof value !== "bigint") throw new TypeError(`${name} must be a bigint`);
  if (value < 0n || value > max) throw new RangeError(`${name} out of range 0..${max}: ${value}`);
}

function uintBytes(name: string, value: bigint, size: 8 | 16): Uint8Array {
  assertUint(name, value, size === 8 ? U64_MAX : U128_MAX);
  const out = new Uint8Array(size);
  let rest = value;
  for (let i = size - 1; i >= 0; i--) {
    out[i] = Number(rest & 0xffn);
    rest >>= 8n;
  }
  return out;
}

function stringBytes(name: string, value: string): Uint8Array {
  if (typeof value !== "string") throw new TypeError(`${name} must be a string`);
  // TextEncoder would silently turn a lone surrogate into U+FFFD.
  if (/\p{Surrogate}/u.test(value)) throw new RangeError(`${name} is not well-formed Unicode`);
  const bytes = utf8.encode(value);
  if (bytes.length > 0xffff) throw new RangeError(`${name} is longer than 65535 bytes`);
  const out = new Uint8Array(2 + bytes.length);
  out[0] = bytes.length >> 8;
  out[1] = bytes.length & 0xff;
  out.set(bytes, 2);
  return out;
}

/** The exact bytes that get signed. See spec/iou.md. */
export function encodeIou(fields: IouFields): Uint8Array {
  const parts = [
    utf8.encode(DOMAIN_TAG),
    stringBytes("chainId", fields.chainId),
    stringBytes("contract", fields.contract),
    uintBytes("passportId", fields.passportId, 8),
    stringBytes("payee", fields.payee),
    uintBytes("cumulativeAmount", fields.cumulativeAmount, 16),
    uintBytes("seq", fields.seq, 8),
  ];
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

export function digest(fields: IouFields): Uint8Array {
  return sha256(encodeIou(fields));
}

export function sign(fields: IouFields, privKey: Uint8Array): IouSignature {
  // prehash: false, because the digest already is the message hash.
  const signature = secp256k1.sign(digest(fields), privKey, { prehash: false, lowS: true });
  return { signature, pubkey: secp256k1.getPublicKey(privKey, true) };
}

/**
 * False for a bad, high-S or malformed signature or public key.
 * Throws if the fields themselves cannot be encoded.
 */
export function verify(fields: IouFields, signature: Uint8Array, pubkey: Uint8Array): boolean {
  const hash = digest(fields);
  if (signature.length !== 64 || pubkey.length !== 33) return false;
  try {
    return secp256k1.verify(signature, hash, pubkey, { prehash: false, lowS: true });
  } catch {
    return false;
  }
}
