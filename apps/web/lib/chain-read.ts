// Reads go to the chain from the browser. If the chain is blocked or unreachable from the reader's
// network, the same read goes through our server, and the direct route is left alone for a while.
import { ChainUnreachable } from "@arrhessa/core";

export type Route = "direct" | "proxy" | "down";

export interface ReaderOptions {
  now?: () => number;
  /** How long a direct read may take before it counts as failed. */
  directMs?: number;
  proxyMs?: number;
}

const FIRST_WAIT_MS = 30_000;
const LONGEST_WAIT_MS = 300_000;
/** With both routes down, the direct one is tried again soon. */
const DOWN_WAIT_MS = 10_000;

function within<T>(ms: number, work: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new ChainUnreachable("the chain took too long")), ms);
  });
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
}

export function createReader({
  now = Date.now,
  directMs = 6000,
  proxyMs = 12_000,
}: ReaderOptions = {}) {
  let route: Route = "direct";
  let skipUntil = 0;
  let failures = 0;
  const listeners = new Set<() => void>();
  const set = (next: Route) => {
    if (next === route) return;
    route = next;
    for (const listener of listeners) listener();
  };

  /** A `ChainUnreachable` from either read moves on; anything else is the chain's answer. */
  async function read<T>(direct: () => Promise<T>, proxy: () => Promise<T>): Promise<T> {
    if (now() >= skipUntil) {
      try {
        const answer = await within(directMs, direct());
        failures = 0;
        set("direct");
        return answer;
      } catch (error) {
        if (!(error instanceof ChainUnreachable)) {
          set("direct");
          throw error;
        }
        console.warn("direct chain read failed, trying our server:", error);
        // Reads that failed together count once.
        if (now() >= skipUntil) {
          skipUntil = now() + Math.min(LONGEST_WAIT_MS, FIRST_WAIT_MS * 2 ** failures++);
        }
      }
    }
    try {
      const answer = await within(proxyMs, proxy());
      set("proxy");
      return answer;
    } catch (error) {
      if (!(error instanceof ChainUnreachable)) {
        set("proxy");
        throw error;
      }
      console.warn("chain read through our server failed:", error);
      skipUntil = Math.min(skipUntil, now() + DOWN_WAIT_MS);
      set("down");
      throw error;
    }
  }

  return {
    read,
    route: (): Route => route,
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

/** The one reader the page uses, so every read learns from the others. */
export const chainReads = createReader();
