import { addressOf, publicKeyOf, signRequest, type ExecuteRequest } from "./auth.ts";
import type { ContractClient, ContractEvent } from "./client.ts";

export interface HttpClientOptions {
  url: string;
  /** The wallet key. Without it only settle and equivocation reports are accepted. */
  privateKey?: Uint8Array;
  /** Sender name for unsigned messages. */
  sender?: string;
}

/** The contract could not be reached, as opposed to refusing a message. */
export class ChainUnreachable extends Error {
  override name = "ChainUnreachable";
}

export interface ContractInfo {
  chain_id: string;
  contract: string;
  simulated: boolean;
}

async function call<T>(url: string, body?: unknown): Promise<T> {
  let response: Response;
  try {
    response = await fetch(
      url,
      body === undefined
        ? {}
        : {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(body),
          },
    );
  } catch {
    throw new ChainUnreachable("the contract service is unreachable");
  }
  const json = (await response.json().catch(() => ({}))) as { error?: string };
  if (response.status >= 500) throw new ChainUnreachable(json.error ?? "contract service error");
  if (!response.ok) throw new Error(json.error ?? `request failed (${response.status})`);
  return json as T;
}

export const contractInfo = (url: string) => call<ContractInfo>(`${url}/info`);

/** ContractClient over apps/mock-server. */
export function httpContractClient({ url, privateKey, sender }: HttpClientOptions): ContractClient {
  let last = 0;
  const query = <T>(msg: object) => call<T>(`${url}/query`, msg);
  return {
    async execute(msg, funds = 0n) {
      const from = privateKey ? addressOf(publicKeyOf(privateKey)) : (sender ?? "anonymous");
      let request: ExecuteRequest = { sender: from, msg, funds: funds.toString() };
      if (privateKey) {
        // Strictly increasing, so a captured request cannot be replayed.
        last = Math.max(Date.now(), last + 1);
        request = signRequest(await contractInfo(url), request, privateKey, last);
      }
      return call<{ events: ContractEvent[] }>(`${url}/execute`, request);
    },
    verify: (passport_id, payee) => query({ verify: { passport_id, payee } }),
    passport: (passport_id) => query({ passport: { passport_id } }),
    passportByDid: (did) => query({ passport_by_did: { did } }),
  };
}
