// How a wallet proves who it is to the mock server. The real chain does this with a
// transaction signature, so none of this survives integration.
import { secp256k1 } from "@noble/curves/secp256k1.js";
import { ripemd160 } from "@noble/hashes/legacy.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { bech32 } from "@scure/base";
import type { ExecuteMsg } from "./client.ts";

export const publicKeyOf = (privateKey: Uint8Array): Uint8Array =>
  secp256k1.getPublicKey(privateKey, true);

/** The standard Cosmos address of a compressed secp256k1 key. */
export const addressOf = (pubkey: Uint8Array, prefix = "me"): string =>
  bech32.encode(prefix, bech32.toWords(ripemd160(sha256(pubkey))));

export interface ExecuteRequest {
  sender: string;
  msg: ExecuteMsg;
  funds: string;
  /** Present when the sender signed. Settle and equivocation reports may be anonymous. */
  auth?: { nonce: number; pubkey: string; signature: string };
}

const digestOf = (
  chain: { chain_id: string; contract: string },
  r: Pick<ExecuteRequest, "sender" | "msg" | "funds">,
  nonce: number,
) =>
  sha256(
    new TextEncoder().encode(
      JSON.stringify([chain.chain_id, chain.contract, r.sender, r.msg, r.funds, nonce]),
    ),
  );

const b64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));
const unb64 = (text: string) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));

export function signRequest(
  chain: { chain_id: string; contract: string },
  request: Pick<ExecuteRequest, "sender" | "msg" | "funds">,
  privateKey: Uint8Array,
  nonce: number,
): ExecuteRequest {
  const signature = secp256k1.sign(digestOf(chain, request, nonce), privateKey, { prehash: false });
  return {
    ...request,
    auth: { nonce, pubkey: b64(publicKeyOf(privateKey)), signature: b64(signature) },
  };
}

/** True if the request is signed by the key behind `sender`. */
export function verifyRequest(
  chain: { chain_id: string; contract: string },
  request: ExecuteRequest,
): boolean {
  const { auth, sender } = request;
  if (!auth) return false;
  try {
    const pubkey = unb64(auth.pubkey);
    return (
      addressOf(pubkey) === sender &&
      secp256k1.verify(unb64(auth.signature), digestOf(chain, request, auth.nonce), pubkey, {
        prehash: false,
      })
    );
  } catch {
    return false;
  }
}

/** A well-formed, lower-case account address with this prefix. */
export function isAddress(text: string, prefix = "me"): boolean {
  if (text !== text.toLowerCase()) return false;
  try {
    const decoded = bech32.decode(text as `${string}1${string}`);
    return decoded.prefix === prefix && bech32.fromWords(decoded.words).length === 20;
  } catch {
    return false;
  }
}
