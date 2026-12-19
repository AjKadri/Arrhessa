import type { ContractClient, ContractEvent } from "@arrhessa/core";
import type { Ledger, LedgerEntry } from "./ledger.ts";

export interface SettlerOptions {
  client: ContractClient;
  ledger: Ledger;
  everyCalls?: number;
  everyMs?: number;
  /** Settle as soon as this much is unsettled. */
  threshold?: bigint;
  now?: () => number;
  onSettle?: (entry: LedgerEntry, events: ContractEvent[]) => void;
  onError?: (error: unknown, entry: LedgerEntry) => void;
}

export interface Settler {
  /** Called after a call is accepted; settles if the entry is due. */
  accepted(entry: LedgerEntry): void;
  /** Settles every entry that is due. */
  tick(): Promise<void>;
  /** Settles everything outstanding, due or not. */
  flush(): Promise<void>;
  /** Runs tick() on a timer. Returns a stop function. */
  start(intervalMs?: number): () => void;
}

const outstanding = (e: LedgerEntry) => BigInt(e.seq) > BigInt(e.settledSeq);

export function createSettler({
  client,
  ledger,
  everyCalls = 20,
  everyMs = 120_000,
  threshold,
  now = Date.now,
  onSettle,
  onError,
}: SettlerOptions): Settler {
  const running = new Map<string, Promise<void>>();

  const due = (e: LedgerEntry) =>
    outstanding(e) &&
    (e.calls >= everyCalls ||
      now() - e.since >= everyMs ||
      (threshold !== undefined && BigInt(e.cumulative) - BigInt(e.settledCumulative) >= threshold));

  async function submit(sent: LedgerEntry): Promise<void> {
    try {
      // Safe to repeat: the contract ignores a seq it has already settled, so a crash between
      // this and the ledger write cannot pay twice.
      const { events } = await client.execute({
        settle: {
          iou: {
            passport_id: sent.passportId,
            payee: sent.payee,
            cumulative_amount: sent.cumulative,
            seq: sent.seq,
            signature: sent.signature,
          },
        },
      });
      // More calls may have been accepted while the transaction was in flight.
      const current = ledger.get(sent.passportId, sent.payee)!;
      ledger.set({
        ...current,
        settledSeq: sent.seq,
        settledCumulative: sent.cumulative,
        calls: current.calls - sent.calls,
        since: now(),
        settlements: current.settlements + 1,
      });
      onSettle?.(sent, events);
    } catch (error) {
      // Kept as outstanding and retried on a later tick.
      onError?.(error, sent);
    }
  }

  function settle(entry: LedgerEntry): Promise<void> {
    const key = JSON.stringify([entry.passportId, entry.payee]);
    let task = running.get(key);
    if (!task) {
      task = submit(entry).finally(() => running.delete(key));
      running.set(key, task);
    }
    return task;
  }

  const settleAll = async (which: (e: LedgerEntry) => boolean) => {
    await Promise.all(running.values());
    await Promise.all(ledger.entries().filter(which).map(settle));
  };

  return {
    accepted(entry) {
      if (due(entry)) queueMicrotask(() => void settle(ledger.get(entry.passportId, entry.payee)!));
    },
    tick: () => settleAll(due),
    flush: () => settleAll(outstanding),
    start(intervalMs = 10_000) {
      const timer = setInterval(() => void settleAll(due), intervalMs);
      timer.unref();
      return () => clearInterval(timer);
    },
  };
}
