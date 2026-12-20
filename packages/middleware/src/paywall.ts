import type { IncomingMessage, ServerResponse } from "node:http";
import {
  decodeIouHeader,
  verify,
  type ContractClient,
  type IouHeader,
  type VerifyResponse,
} from "@arrhessa/core";
import type { Ledger, LedgerEntry } from "./ledger.ts";
import type { Settler } from "./settler.ts";

export interface PaywallOptions {
  price: bigint;
  payee: string;
  client: ContractClient;
  chainId: string;
  contract: string;
  ledger: Ledger;
  settler?: Settler;
  /** Told about each call that was served and charged. */
  onAccept?: (call: AcceptedCall) => void;
  /** How long a verify() answer may be reused. At most 5 seconds. */
  cacheMs?: number;
  now?: () => number;
}

export interface AcceptedCall {
  passportId: string;
  payee: string;
  seq: string;
  /** What this call added. */
  amount: string;
}

export type RejectReason =
  | "bad_signature"
  | "stale_seq"
  | "over_allowance"
  | "passport_frozen"
  | "revoked"
  | "wrong_payee"
  | "wrong_chain"
  | "unknown_key"
  | "over_cap"
  | "underpaid";

interface Pending {
  seq: bigint;
  cumulative: bigint;
  /** What this IOU adds to what was already signed. */
  added: bigint;
}

const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64");
const max = (...values: bigint[]) => values.reduce((a, b) => (b > a ? b : a));

/**
 * Express (or plain Node) middleware that charges `price` per call. The call is only charged
 * if the handler answers below 400.
 */
export function arrhessa(options: PaywallOptions) {
  const { price, payee, client, chainId, contract, ledger, settler, onAccept } = options;
  const cacheMs = Math.min(options.cacheMs ?? 5000, 5000);
  const now = options.now ?? Date.now;
  const cache = new Map<string, { at: number; settlements: number; value: VerifyResponse }>();
  const pending = new Map<string, Set<Pending>>();

  async function passportState(id: string): Promise<VerifyResponse> {
    const settlements = ledger.get(id, payee)?.settlements ?? 0;
    const hit = cache.get(id);
    if (hit && hit.settlements === settlements && now() - hit.at < cacheMs) return hit.value;
    const at = now();
    const value = await client.verify(id, payee);
    cache.set(id, { at, settlements, value });
    return value;
  }

  /** Checks the IOU and, if it passes, reserves it. No await: check and reserve are atomic. */
  function reserve(id: string, iou: IouHeader, state: VerifyResponse): RejectReason | Pending {
    const { passport } = state;
    if (passport.status === "frozen") return "passport_frozen";
    if (passport.status === "revoked") return "revoked";
    if (!state.payee_allowed) return "over_allowance";

    const entry = ledger.get(id, payee);
    const held = [...(pending.get(id) ?? [])];
    const settled = max(BigInt(state.settled_cumulative), BigInt(entry?.settledCumulative ?? 0));
    const lastSeq = max(
      BigInt(state.settled_seq),
      BigInt(entry?.seq ?? 0),
      ...held.map((p) => p.seq),
    );
    const lastCumulative = max(
      settled,
      BigInt(entry?.cumulative ?? 0),
      ...held.map((p) => p.cumulative),
    );
    if (iou.seq <= lastSeq) return "stale_seq";
    const delta = iou.cumulativeAmount - lastCumulative;
    if (delta < price) return "underpaid";
    if (delta > (iou.seq - lastSeq) * BigInt(passport.per_call_cap)) return "over_cap";
    const unsettled = iou.cumulativeAmount - settled;
    if (unsettled > BigInt(state.payee_allowance)) return "over_allowance";
    if (unsettled > BigInt(passport.budget_remaining)) return "over_allowance";
    if (BigInt(passport.spent_today) + unsettled > BigInt(passport.daily_cap)) return "over_cap";

    const reserved = { seq: iou.seq, cumulative: iou.cumulativeAmount, added: delta };
    pending.set(id, (pending.get(id) ?? new Set()).add(reserved));
    return reserved;
  }

  function commit(id: string, iou: IouHeader): LedgerEntry {
    const entry = ledger.get(id, payee);
    const newer = !entry || iou.seq > BigInt(entry.seq);
    const idle = !entry || entry.seq === entry.settledSeq;
    const next: LedgerEntry = {
      passportId: id,
      payee,
      seq: newer ? iou.seq.toString() : entry.seq,
      cumulative: newer ? iou.cumulativeAmount.toString() : entry.cumulative,
      signature: newer ? b64(iou.signature) : entry.signature,
      settledSeq: entry?.settledSeq ?? "0",
      settledCumulative: entry?.settledCumulative ?? "0",
      calls: (entry?.calls ?? 0) + 1,
      since: idle ? now() : entry.since,
      settlements: entry?.settlements ?? 0,
    };
    ledger.set(next);
    return next;
  }

  return async function paywall(
    req: IncomingMessage,
    res: ServerResponse,
    next: (error?: unknown) => void,
  ): Promise<void> {
    const answer = (status: number, body: object) => {
      res.statusCode = status;
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify(body));
    };
    const refuse = (reason?: RejectReason) =>
      answer(402, {
        scheme: "arrhessa-iou-v1",
        price: price.toString(),
        payee,
        passport_required: true,
        chain_id: chainId,
        contract,
        reason,
      });

    const header = req.headers["x-iou"];
    if (typeof header !== "string") return refuse();
    let iou: IouHeader;
    try {
      iou = decodeIouHeader(header);
    } catch {
      return refuse("bad_signature");
    }
    if (iou.chainId !== chainId || iou.contract !== contract) return refuse("wrong_chain");
    if (iou.payee !== payee) return refuse("wrong_payee");

    const id = iou.passportId.toString();
    let state: VerifyResponse;
    try {
      state = await passportState(id);
    } catch {
      // Never serve without having seen the passport.
      return answer(503, { error: "chain unreachable or unknown passport" });
    }
    if (b64(iou.pubkey) !== state.passport.agent_pubkey) return refuse("unknown_key");
    const fields = {
      chainId,
      contract,
      passportId: iou.passportId,
      payee,
      cumulativeAmount: iou.cumulativeAmount,
      seq: iou.seq,
    };
    if (!verify(fields, iou.signature, iou.pubkey)) return refuse("bad_signature");

    const reserved = reserve(id, iou, state);
    if (typeof reserved === "string") return refuse(reserved);

    let decided = false;
    const writeHead = res.writeHead;
    // Decide when the status is known, and record the IOU before any bytes leave.
    res.writeHead = function (this: ServerResponse, status: number, ...rest: unknown[]) {
      if (!decided) {
        decided = true;
        pending.get(id)?.delete(reserved);
        if (status < 400) {
          const entry = commit(id, iou);
          res.setHeader("x-iou-accepted", iou.seq.toString());
          settler?.accepted(entry);
          try {
            onAccept?.({
              passportId: id,
              payee,
              seq: iou.seq.toString(),
              amount: reserved.added.toString(),
            });
          } catch (error) {
            // Reporting must never take down a call that is already charged.
            console.error("onAccept failed:", error);
          }
        } else {
          res.setHeader("x-iou-released", iou.seq.toString());
        }
      }
      return (writeHead as (...args: unknown[]) => ServerResponse).call(this, status, ...rest);
    } as typeof res.writeHead;
    // If the client hangs up first, the reservation stays until the handler answers. Dropping it
    // would let the same IOU start the work again for free.
    next();
  };
}
