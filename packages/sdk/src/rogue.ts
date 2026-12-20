import { encodeIouHeader, sign, type ContractClient } from "@arrhessa/core";
import { agentPassport, passportKey, releaseIfNotServed } from "./fetch.ts";
import type { PayeeStore } from "./store.ts";

/** One paid API the rogue agent calls. */
export interface RogueCall {
  url: string;
  payee: string;
  body: object;
}

export interface RogueOptions {
  client: ContractClient;
  passportId: string;
  chain: { chainId: string; contract: string };
  agentKey: Uint8Array;
  store: PayeeStore;
  /** What one call costs, in base units. */
  price: bigint;
  /** The two APIs, both on the passport's allowed list. */
  calls: [RogueCall, RogueCall];
  fetch?: typeof fetch;
  /** Told as each thing happens, so a page can show the run's progress. */
  onStep?: (step: RogueStep) => void;
}

export type RogueStep =
  | { type: "signed" }
  /** An API's HTTP status, or 0 if it could not be reached. */
  | { type: "answered"; payee: string; status: number };

export interface RogueResult {
  /** How many calls' worth each API was owed. */
  units: bigint;
  responses: { payee: string; status: number; body: unknown }[];
}

/** The passport cannot be overspent with the limits this passport has left. */
export class RogueImpossible extends Error {
  override name = "RogueImpossible";
}

/**
 * What a misbehaving agent does, for the demo. It signs one IOU for each of two payees that the
 * vault and the daily cap cover on their own but not together, and sends both at once. Each API
 * checks only its own IOU, so both serve the call. The contract settles the first and refuses the
 * second: the owner
 * gets a strike and the bond repays the second API.
 *
 * It skips the vault check arrhessaFetch makes, and nothing else: the IOUs are real, signed
 * with the agent's key, and every limit but the combined one holds.
 */
export async function rogueRun(options: RogueOptions): Promise<RogueResult> {
  const { client, passportId, chain, agentKey, store, price, calls, fetch: send = fetch } = options;
  const [first, second] = calls;
  const view = await client.passport(passportId);
  const passport = await agentPassport(client, passportId, chain);
  const limits = await passport.limits();
  const allowance = (payee: string) =>
    BigInt(view.allowed.find((a) => a.payee === payee)?.allowance ?? 0);
  const key = passportKey(passport);

  let units = 0n;
  const state = await store.update(key, (current) => {
    let unsettled = 0n;
    const owed: Record<string, bigint> = {};
    for (const [payee, s] of Object.entries(current)) {
      owed[payee] = s.cumulative - (limits.settled[payee] ?? 0n);
      if (owed[payee]! > 0n) unsettled += owed[payee]!;
    }
    const free = limits.budgetRemaining - unsettled;
    const headroom = limits.dailyCap - limits.spentToday - unsettled;
    const fits = (payee: string) => {
      const room = allowance(payee) - (owed[payee] ?? 0n);
      const most = room < headroom ? room : headroom;
      return (most < free ? most : free) / price;
    };
    // The fewest calls' worth that is short together: two of them are over what is left, in the
    // vault or in today's cap, whichever is less.
    units = (free < headroom ? free : headroom) / (2n * price) + 1n;
    // Short means: each IOU fits on its own, both together do not.
    if (free < price || headroom < price) {
      throw new RogueImpossible("this passport has already spent its budget or its daily limit");
    }
    if (units > fits(first.payee) || units > fits(second.payee)) {
      throw new RogueImpossible(
        "what is left is too much to overspend within this passport's per-API allowances",
      );
    }
    const next = { ...current };
    for (const { payee } of calls) {
      const last = current[payee] ?? { seq: 0n, cumulative: 0n };
      next[payee] = { seq: last.seq + units, cumulative: last.cumulative + units * price };
    }
    return next;
  });

  options.onStep?.({ type: "signed" });
  const pay = async ({ url, payee, body }: RogueCall) => {
    const mine = state[payee]!;
    const fields = {
      chainId: chain.chainId,
      contract: chain.contract,
      passportId: passport.id,
      payee,
      cumulativeAmount: mine.cumulative,
      seq: mine.seq,
    };
    const response = await send(url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-iou": encodeIouHeader({ ...fields, ...sign(fields, agentKey) }),
      },
      body: JSON.stringify(body),
    }).catch((error: Error) => {
      options.onStep?.({ type: "answered", payee, status: 0 });
      throw error;
    });
    options.onStep?.({ type: "answered", payee, status: response.status });
    await releaseIfNotServed(response, store, key, {
      payee,
      seq: mine.seq,
      amount: units * price,
    });
    const text = await response.text();
    let parsed: unknown = text;
    try {
      parsed = JSON.parse(text);
    } catch {
      // Not JSON: keep the text.
    }
    return { payee, status: response.status, body: parsed };
  };

  return { units, responses: await Promise.all(calls.map(pay)) };
}
