import { encodeIouHeader, sign, type ContractClient } from "@arrhessa/core";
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
  /** What the contract says is left to spend, read fresh for every payment. */
  limits(): Promise<SpendLimits>;
}

export interface SpendLimits {
  budgetRemaining: bigint;
  dailyCap: bigint;
  spentToday: bigint;
  /** Settled cumulative amount by payee. */
  settled: Readonly<Record<string, bigint>>;
}

/** The agent's view of a passport, read from the contract. */
export async function agentPassport(
  client: ContractClient,
  passportId: string,
  chain: { chainId: string; contract: string },
): Promise<AgentPassport> {
  const view = await client.passport(passportId);
  const payees = view.allowed.map((a) => a.payee);
  return {
    ...chain,
    id: BigInt(passportId),
    perCallCap: BigInt(view.per_call_cap),
    payees,
    async limits() {
      // Settled amounts first: a settlement landing between the reads then only makes the
      // answer more cautious.
      const settled = await Promise.all(
        payees.map(async (payee) => {
          const { settled_cumulative } = await client.verify(passportId, payee);
          return [payee, BigInt(settled_cumulative)] as const;
        }),
      );
      const now = await client.passport(passportId);
      return {
        budgetRemaining: BigInt(now.budget_remaining),
        dailyCap: BigInt(now.daily_cap),
        spentToday: BigInt(now.spent_today),
        settled: Object.fromEntries(settled),
      };
    },
  };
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

/** The key a passport's signed amounts are kept under in a PayeeStore. */
export function passportKey(passport: { chainId: string; contract: string; id: bigint }): string {
  return JSON.stringify([passport.chainId, passport.contract, String(passport.id)]);
}

/**
 * Stops counting `amount` if the server said no, or that it did not serve the call. The seq stays
 * used. Without this, every refused call would still be paid for by the next accepted one. After
 * a network error or any other status we cannot know, so the amount stays counted.
 */
export async function releaseIfNotServed(
  response: Response,
  store: PayeeStore,
  key: string,
  { payee, seq, amount }: { payee: string; seq: bigint; amount: bigint },
): Promise<void> {
  const released = response.headers.get("x-iou-released") === seq.toString();
  const refused = response.status === 402 && typeof (await body(response)).reason === "string";
  if (!released && !refused) return;
  await store.update(key, (current) => {
    const mine = current[payee];
    return mine?.seq === seq
      ? { ...current, [payee]: { seq, cumulative: mine.cumulative - amount } }
      : current;
  });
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
  const key = passportKey(passport);

  return inTurn(store, `${key} ${payee}`, async () => {
    const limits = await passport.limits();
    // Recorded before signing: after a crash this seq counts as used. The check and the
    // record are one atomic update, so calls to different payees cannot both take the last
    // of the budget.
    const state = await store.update(key, (current) => {
      // Signed and not yet settled, to every payee, including this call.
      let unsettled = price;
      for (const [other, s] of Object.entries(current)) {
        const owed = s.cumulative - (limits.settled[other] ?? 0n);
        if (owed > 0n) unsettled += owed;
      }
      if (unsettled > limits.budgetRemaining) {
        throw new ChallengeRefused("this call would spend past what is left in the vault");
      }
      if (limits.spentToday + unsettled > limits.dailyCap) {
        throw new ChallengeRefused("this call would spend past what is left of the daily cap");
      }
      const last = current[payee] ?? { seq: 0n, cumulative: 0n };
      return { ...current, [payee]: { seq: last.seq + 1n, cumulative: last.cumulative + price } };
    });
    const mine = state[payee]!;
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

    await releaseIfNotServed(paid, store, key, { payee, seq: mine.seq, amount: price });
    return paid;
  });
}
