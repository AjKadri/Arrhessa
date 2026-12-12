// The calls this service was paid for, for the indexer. They are not on chain until settled.
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { PAGE_SIZE, type Activity, type ActivityPage } from "@arrhessa/core";
import type { AcceptedCall } from "@arrhessa/middleware";

const KEEP = 2000;

interface Saved {
  log: string;
  next: number;
  records: Activity[];
}

/** Without a file the log lives only as long as the process. */
export function callLog(file?: string) {
  let saved: Saved = { log: crypto.randomUUID(), next: 1, records: [] };
  if (file) {
    try {
      saved = JSON.parse(readFileSync(file, "utf8")) as Saved;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
  return {
    add({ passportId, ...attributes }: AcceptedCall) {
      const record = { id: saved.next++, time: Date.now(), passportId, type: "call", attributes };
      saved.records = [...saved.records, record].slice(-KEEP);
      if (!file) return;
      writeFileSync(`${file}.tmp`, JSON.stringify(saved));
      renameSync(`${file}.tmp`, file);
    },
    page: (after: number): ActivityPage => ({
      log: saved.log,
      records: saved.records.filter((r) => r.id > after).slice(0, PAGE_SIZE),
    }),
  };
}
