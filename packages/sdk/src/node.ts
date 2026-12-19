import { open, readFile, rename } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import type { PassportState, PayeeStore } from "./store.ts";

type Saved = Record<string, Record<string, { seq: string; cumulative: string }>>;

// Shared by every store on the same file, so their writes never interleave.
const queues = new Map<string, Promise<unknown>>();

async function load(path: string): Promise<Saved> {
  try {
    // A damaged file throws here. Starting again from zero would reuse seqs.
    return JSON.parse(await readFile(path, "utf8")) as Saved;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw error;
  }
}

async function save(path: string, saved: Saved): Promise<void> {
  const temp = `${path}.tmp`;
  const file = await open(temp, "w", 0o600);
  try {
    await file.writeFile(JSON.stringify(saved));
    await file.sync();
  } finally {
    await file.close();
  }
  await rename(temp, path);
  const folder = await open(dirname(path), "r");
  try {
    await folder.sync();
  } finally {
    await folder.close();
  }
}

/** Node store in one JSON file. Use each file from one process at a time. */
export function fileStore(file: string): PayeeStore {
  const path = resolve(file);
  return {
    update(key, change) {
      const run = async () => {
        const saved = await load(path);
        const current: PassportState = Object.fromEntries(
          Object.entries(saved[key] ?? {}).map(([payee, s]) => [
            payee,
            { seq: BigInt(s.seq), cumulative: BigInt(s.cumulative) },
          ]),
        );
        const next = change(current);
        saved[key] = Object.fromEntries(
          Object.entries(next).map(([payee, s]) => [
            payee,
            { seq: s.seq.toString(), cumulative: s.cumulative.toString() },
          ]),
        );
        await save(path, saved);
        return next;
      };
      const result = (queues.get(path) ?? Promise.resolve()).then(run);
      queues.set(
        path,
        result.catch(() => {}),
      );
      return result;
    },
  };
}
