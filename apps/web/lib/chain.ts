// The three chain reads the pages make, each with the fallback through our server.
import {
  ChainUnreachable,
  readBalance,
  readMeId,
  type ContractClient,
  type PassportByDidResponse,
  type VerifyResponse,
  type Passport,
} from "@arrhessa/core";
import { chainReads } from "./chain-read.ts";
import { DENOM, REST_URL } from "./config.ts";

const PROXY = "/api/chain";

export const meIdOf = (address: string) =>
  chainReads.read(
    () => readMeId(REST_URL, address),
    () => readMeId(PROXY, address),
  );

export const balanceOf = (address: string) =>
  chainReads.read(
    () => readBalance(REST_URL, address, DENOM),
    () => readBalance(PROXY, address, DENOM),
  );

async function proxied<T>(path: string, params: Record<string, string>): Promise<T> {
  let response: Response;
  let body: { data?: T; message?: string };
  try {
    response = await fetch(`${PROXY}/${path}?${new URLSearchParams(params)}`);
    body = (await response.json()) as typeof body;
  } catch {
    throw new ChainUnreachable("our server is unreachable");
  }
  if (response.ok && body.data !== undefined) return body.data;
  // The contract's own no, such as a passport that does not exist.
  if (body.message?.includes("query wasm contract failed")) throw new Error(body.message);
  throw new ChainUnreachable(`our server could not read the chain (${response.status})`);
}

/** The same client, with its reads able to go through our server. Signing is unchanged. */
export function withFallback(client: ContractClient): ContractClient {
  return {
    execute: (msg, funds) => client.execute(msg, funds),
    passport: (id) =>
      chainReads.read(
        () => client.passport(id),
        () => proxied<Passport>("passport", { id }),
      ),
    passportByDid: (did) =>
      chainReads.read(
        () => client.passportByDid(did),
        () => proxied<PassportByDidResponse>("passport", { did }),
      ),
    verify: (id, payee) =>
      chainReads.read(
        () => client.verify(id, payee),
        () => proxied<VerifyResponse>("verify", { id, payee }),
      ),
  };
}
