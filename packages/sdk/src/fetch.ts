import { encodeIouHeader, sign } from "@arrhessa/core";
import type { PayeeStore } from "./store.ts";

/**
 * The agent's own view of its passport, taken from the contract, never from an API.
 * It is what stops a server from getting the owner struck and slashed.
 */
export interface AgentPassport {
  id: bigint;
  chainId: string;
  contract: string;
  perCallCap: bigint;
  /** Payees on the allowed list. */
  payees: readonly string[];
}

export interface ArrhessaOptions {
  passport: AgentPassport;
  agentKey: Uint8Array;
  store: PayeeStore;
  fetch?: typeof fetch;
}

/** The SDK would not sign a challenge. Nothing was sent or recorded. */
export class ChallengeRefused extends Error {
  override name = "ChallengeRefused";
}

interface Challenge {
  price: bigint;
  payee: string;
}

async function body(response: Response): Promise<Record<string, unknown>> {
  try {
    const json: unknown = await response.clone().json();
    return typeof json === "object" && json !== null ? (json as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function accept(challenge: Record<string, unknown>, passport: AgentPassport): Challenge {
  const { price, payee, chain_id, contract } = challenge;
  if (chain_id !== passport.chainId || contract !== passport.contract) {
    throw new ChallengeRefused("the challenge is for another chain or contract");
  }
  if (typeof payee !== "string" || !passport.payees.includes(payee)) {
    throw new ChallengeRefused("the payee is not on the passport's allowed list");
  }
  if (typeof price !== "string" || !/^[1-9][0-9]{0,38}$/.test(price)) {
    throw new ChallengeRefused("the price is not a positive integer string");
  }
  if (BigInt(price) > passport.perCallCap) {
    throw new ChallengeRefused(`the price ${price} is over the per-call cap`);
  }
  return { price: BigInt(price), payee };
}

// Calls to one payee go one at a time, so IOUs arrive in seq order.
const queues = new WeakMap<PayeeStore, Map<string, Promise<unknown>>>();

function inTurn<T>(store: PayeeStore, key: string, task: () => Promise<T>): Promise<T> {
  const queue = queues.get(store) ?? new Map<string, Promise<unknown>>();
  queues.set(store, queue);
  const result = (queue.get(key) ?? Promise.resolve()).then(task);
  queue.set(
    key,
    result.catch(() => {}),
  );
  return result;
}

/**
 * fetch() that pays. On an Arrhessa 402 it signs the next IOU for that payee and retries once;
 * any other response is returned as it came.
 */
export async function arrhessaFetch(
  url: string | URL,
  init: RequestInit,
  { passport, agentKey, store, fetch: send = fetch }: ArrhessaOptions,
): Promise<Response> {
  if (init.body instanceof ReadableStream) {
    throw new TypeError("a stream body cannot be sent twice");
  }
  const first = await send(url, init);
  if (first.status !== 402) return first;
  const challenge = await body(first);
  if (challenge.scheme !== "arrhessa-iou-v1") return first;
  const { price, payee } = accept(challenge, passport);
  const key = JSON.stringify([passport.chainId, passport.contract, String(passport.id), payee]);

  return inTurn(store, key, async () => {
    // Recorded before signing: after a crash this seq counts as used.
    const mine = await store.update(key, (s) => ({
      seq: s.seq + 1n,
      cumulative: s.cumulative + price,
    }));
    const fields = {
      chainId: passport.chainId,
      contract: passport.contract,
      passportId: passport.id,
      payee,
      cumulativeAmount: mine.cumulative,
      seq: mine.seq,
    };
    const headers = new Headers(init.headers);
    headers.set(
      "X-IOU",
      encodeIouHeader({
        chainId: passport.chainId,
        contract: passport.contract,
        passportId: passport.id,
        payee,
        cumulativeAmount: mine.cumulative,
        seq: mine.seq,
        ...sign(fields, agentKey),
      }),
    );
    const paid = await send(url, { ...init, headers });

    // The server said no, or that it did not serve the call: stop counting this price. The seq stays used. Without this, every
    // refused call would still be paid for by the next accepted one. After a network error
    // or any other status we cannot know, so the price stays counted.
    const released = paid.headers.get("x-iou-released") === mine.seq.toString();
    if (released || (paid.status === 402 && typeof (await body(paid)).reason === "string")) {
      await store.update(key, (s) =>
        s.seq === mine.seq ? { seq: s.seq, cumulative: s.cumulative - price } : s,
      );
    }
    return paid;
  });
}
