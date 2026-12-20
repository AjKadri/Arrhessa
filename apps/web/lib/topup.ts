// Server only. Sends each new address a little testnet MEC from the team wallet, once.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { isAddress } from "@arrhessa/core";

/** Flat fee of a top-up transfer. ME Hub refuses any transaction paying less. */
export const TOPUP_FEE = 10_000n;

export interface Sender {
  /** What the top-up wallet holds. */
  balance(): Promise<bigint>;
  /** Signs a transfer without sending it, so its hash is known first. */
  sign(to: string, amount: bigint): Promise<{ hash: string; broadcast(): Promise<boolean> }>;
  find(hash: string): Promise<"ok" | "failed" | "unknown">;
}

export interface TopupOptions {
  file: string;
  amount: bigint;
  dailyCap: bigint;
  hasMeId: (address: string) => Promise<boolean>;
  sender: Sender;
  now?: () => number;
}

export type TopupResult =
  | "sent"
  | "already"
  | "pending"
  | "no_me_id"
  | "daily_cap"
  | "empty"
  | "bad_address"
  | "failed"
  | "chain_unreachable";

interface Entry {
  hash: string;
  amount: string;
  at: number;
  sent: boolean;
}

// A transfer expires on chain long before this, so sending again cannot pay twice.
const GIVE_UP_MS = 30 * 60_000;

export function createTopup(options: TopupOptions) {
  const { file, amount, dailyCap, hasMeId, sender, now = Date.now } = options;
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
      const found = await sender.find(previous.hash);
      if (found === "ok") {
        save({ ...entries, [address]: { ...previous, sent: true } });
        return "already";
      }
      if (found === "unknown" && now() - previous.at < GIVE_UP_MS) return "pending";
      delete entries[address];
      save(entries);
    }

    if (!(await hasMeId(address))) return "no_me_id";
    const day = (time: number) => new Date(time).toISOString().slice(0, 10);
    const today = Object.values(entries)
      .filter((e) => day(e.at) === day(now()))
      .reduce((sum, e) => sum + BigInt(e.amount), 0n);
    if (today + amount > dailyCap) return "daily_cap";
    if ((await sender.balance()) < amount + TOPUP_FEE) return "empty";

    const transfer = await sender.sign(address, amount);
    const entry = { hash: transfer.hash, amount: amount.toString(), at: now(), sent: false };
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
  return (address: string): Promise<TopupResult> => {
    const result = queue.then(() => handle(address).catch((): TopupResult => "chain_unreachable"));
    queue = result;
    return result;
  };
}
