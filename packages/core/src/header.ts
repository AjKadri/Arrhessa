import { assertUint, U128_MAX, U64_MAX } from "./iou.ts";

/** Contents of the X-IOU request header. See spec/iou.md. */
export interface IouHeader {
  chainId: string;
  contract: string;
  passportId: bigint;
  payee: string;
  cumulativeAmount: bigint;
  seq: bigint;
  signature: Uint8Array;
  pubkey: Uint8Array;
}

function toBase64(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function fromBase64(name: string, text: string): Uint8Array {
  let binary: string;
  try {
    binary = atob(text);
  } catch {
    throw new Error(`${name} is not valid base64`);
  }
  // atob tolerates whitespace and missing padding; the spec does not.
  if (btoa(binary) !== text) throw new Error(`${name} is not canonical base64`);
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

function checkLength(name: string, bytes: Uint8Array, length: number): Uint8Array {
  if (bytes.length !== length) throw new Error(`${name} must be ${length} bytes`);
  return bytes;
}

export function encodeIouHeader(header: IouHeader): string {
  assertUint("passportId", header.passportId, U64_MAX);
  assertUint("cumulativeAmount", header.cumulativeAmount, U128_MAX);
  assertUint("seq", header.seq, U64_MAX);
  const json = JSON.stringify({
    chain_id: header.chainId,
    contract: header.contract,
    passport_id: header.passportId.toString(),
    payee: header.payee,
    cumulative_amount: header.cumulativeAmount.toString(),
    seq: header.seq.toString(),
    signature: toBase64(checkLength("signature", header.signature, 64)),
    pubkey: toBase64(checkLength("pubkey", header.pubkey, 33)),
  });
  return toBase64(new TextEncoder().encode(json));
}

/** Parses an untrusted X-IOU header. Throws on anything malformed. Does not check the signature. */
export function decodeIouHeader(value: string): IouHeader {
  const bytes = fromBase64("X-IOU", value);
  let json: unknown;
  try {
    json = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    throw new Error("X-IOU is not UTF-8 JSON");
  }
  if (typeof json !== "object" || json === null) throw new Error("X-IOU is not a JSON object");
  const record = json as Record<string, unknown>;

  const text = (name: string): string => {
    const field = record[name];
    if (typeof field !== "string") throw new Error(`${name} must be a string`);
    return field;
  };
  const uint = (name: string, max: bigint): bigint => {
    const field = text(name);
    // The length cap keeps BigInt() from parsing arbitrarily large input.
    if (field.length > 39 || !/^(0|[1-9][0-9]*)$/.test(field)) {
      throw new Error(`${name} must be a decimal integer string`);
    }
    const parsed = BigInt(field);
    assertUint(name, parsed, max);
    return parsed;
  };

  return {
    chainId: text("chain_id"),
    contract: text("contract"),
    passportId: uint("passport_id", U64_MAX),
    payee: text("payee"),
    cumulativeAmount: uint("cumulative_amount", U128_MAX),
    seq: uint("seq", U64_MAX),
    signature: checkLength("signature", fromBase64("signature", text("signature")), 64),
    pubkey: checkLength("pubkey", fromBase64("pubkey", text("pubkey")), 33),
  };
}
