import { closeSync, fsyncSync, openSync, readFileSync, renameSync, writeSync } from "node:fs";

/** The latest IOU accepted from one passport for one payee, and how far it has been settled. */
export interface LedgerEntry {
  passportId: string;
  payee: string;
  seq: string;
  cumulative: string;
  signature: string;
  settledSeq: string;
  settledCumulative: string;
  /** Calls accepted since the last settlement. */
  calls: number;
  /** When the oldest unsettled call was accepted, in milliseconds. */
  since: number;
  /** Counts settlements, so cached contract state older than one is dropped. */
  settlements: number;
}

/** Synchronous, so a check and the write that follows it cannot be interleaved. */
export interface Ledger {
  get(passportId: string, payee: string): LedgerEntry | undefined;
  set(entry: LedgerEntry): void;
  entries(): LedgerEntry[];
}

const keyOf = (passportId: string, payee: string) => JSON.stringify([passportId, payee]);

function fromList(list: LedgerEntry[], persist: (all: LedgerEntry[]) => void): Ledger {
  const map = new Map(list.map((e) => [keyOf(e.passportId, e.payee), e]));
  return {
    get: (passportId, payee) => map.get(keyOf(passportId, payee)),
    set(entry) {
      const next = new Map(map).set(keyOf(entry.passportId, entry.payee), entry);
      persist([...next.values()]);
      map.set(keyOf(entry.passportId, entry.payee), entry);
    },
    entries: () => [...map.values()],
  };
}

export const memoryLedger = (): Ledger => fromList([], () => {});

/**
 * Ledger in a JSON file, so accepted IOUs survive a crash and still get settled.
 * One process per file. A damaged file throws rather than forgetting what is owed.
 */
export function fileLedger(path: string): Ledger {
  let list: LedgerEntry[] = [];
  try {
    list = JSON.parse(readFileSync(path, "utf8")) as LedgerEntry[];
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  return fromList(list, (all) => {
    const file = openSync(`${path}.tmp`, "w", 0o600);
    try {
      writeSync(file, JSON.stringify(all));
      fsyncSync(file);
    } finally {
      closeSync(file);
    }
    renameSync(`${path}.tmp`, path);
  });
}
