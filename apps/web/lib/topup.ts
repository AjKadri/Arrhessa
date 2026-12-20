// Server only. Sends each new ME ID a little testnet MEC from the top-up wallet, once.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { isAddress } from "@arrhessa/core";

/** Flat fee of a top-up transfer. ME Hub refuses any transaction paying less. */
export const TOPUP_FEE = 10_000n;

export interface Sender {
  /** What the top-up wallet holds. */
  balance(): Promise<bigint>;
  /** Signs a transfer without sending it, so its hash is known first. */
  sign(
    to: string,
    amount: bigint,
  ): Promise<{ hash: string; expires: number; broadcast(): Promise<boolean> }>;
  /** The chain's latest block. */
  height(): Promise<number>;
  find(hash: string): Promise<"ok" | "failed" | "unknown">;
}

export interface TopupOptions {
  file: string;
  amount: bigint;
  dailyCap: bigint;
  /** The ME ID behind an address, or null if it has none. */
  meId: (address: string) => Promise<string | null>;
  sender: Sender;
  now?: () => number;
}

export type TopupResult =
  | "sent"
  | "already"
  | "id_already"
  | "pending"
  | "no_me_id"
  | "daily_cap"
  | "empty"
  | "bad_address"
  | "failed"
  | "busy"
  | "chain_unreachable";

interface Entry {
  hash: string;
  amount: string;
  at: number;
  sent: boolean;
  /** The last block that can include the transfer. */
  expires?: number;
  /** Whose ME ID it went to. Missing on records written before it was kept. */
  did?: string;
}

/** 0.25 MEC each and 4 MEC a day: 16 new users. */
export const DEFAULTS = { amount: 25_000_000n, dailyCap: 400_000_000n };

// Only for records written before the expiry block was kept.
const GIVE_UP_MS = 30 * 60_000;
/** Requests are handled one at a time, so beyond this a caller would only sit and wait. */
const MOST_WAITING = 10;

/** Allows each key `most` requests in every window. */
export function createLimiter(most: number, windowMs: number, now = Date.now) {
  let since = 0;
  const seen = new Map<string, number>();
  return (key: string): boolean => {
    if (now() - since >= windowMs) {
      since = now();
      seen.clear();
    }
    const count = (seen.get(key) ?? 0) + 1;
    seen.set(key, count);
    return count <= most;
  };
}

export function createTopup(options: TopupOptions) {
  const { file, amount, dailyCap, meId, sender, now = Date.now } = options;
  let queue: Promise<unknown> = Promise.resolve();

  function load(): Record<string, Entry> {
    try {
      return JSON.parse(readFileSync(file, "utf8")) as Record<string, Entry>;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
      throw error;
    }
  }
  function save(entries: Record<string, Entry>) {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(`${file}.tmp`, JSON.stringify(entries));
    renameSync(`${file}.tmp`, file);
  }

  async function handle(address: string): Promise<TopupResult> {
    if (!isAddress(address)) return "bad_address";

    const entries = load();
    const previous = entries[address];
    if (previous?.sent) return "already";
    if (previous) {
      // The height first: a transfer can then not slip in between the two questions.
      const height = previous.expires === undefined ? 0 : await sender.height();
      const found = await sender.find(previous.hash);
      if (found === "ok") {
        save({ ...entries, [address]: { ...previous, sent: true } });
        return "already";
      }
      const mayStillLand =
        previous.expires === undefined
          ? now() - previous.at < GIVE_UP_MS
          : height <= previous.expires;
      if (found === "unknown" && mayStillLand) return "pending";
      delete entries[address];
      save(entries);
    }

    const did = await meId(address);
    if (!did) return "no_me_id";
    // One top-up a person: an ME ID can sit behind more than one wallet.
    for (const [other, entry] of Object.entries(entries)) {
      if (entry.did === undefined) {
        entry.did = (await meId(other)) ?? "";
        save(entries);
      }
      if (entry.did === did) return "id_already";
    }
    const day = (time: number) => new Date(time).toISOString().slice(0, 10);
    const today = Object.values(entries)
      .filter((e) => day(e.at) === day(now()))
      .reduce((sum, e) => sum + BigInt(e.amount), 0n);
    if (today + amount > dailyCap) return "daily_cap";
    if ((await sender.balance()) < amount + TOPUP_FEE) return "empty";

    const transfer = await sender.sign(address, amount);
    const { hash, expires } = transfer;
    const entry = { hash, expires, did, amount: amount.toString(), at: now(), sent: false };
    save({ ...entries, [address]: entry });
    let ok: boolean;
    try {
      ok = await transfer.broadcast();
    } catch {
      // It may or may not have gone out. The hash settles it on the next request.
      return "pending";
    }
    if (!ok) {
      save(entries);
      return "failed";
    }
    save({ ...entries, [address]: { ...entry, sent: true } });
    return "sent";
  }

  /** One request at a time: the wallet has one sequence number and one daily total. */
  let waiting = 0;
  return (address: string): Promise<TopupResult> => {
    if (waiting >= MOST_WAITING) return Promise.resolve("busy");
    waiting++;
    const result = queue.then(() => handle(address).catch((): TopupResult => "chain_unreachable"));
    queue = result;
    return result.finally(() => waiting--);
  };
}
