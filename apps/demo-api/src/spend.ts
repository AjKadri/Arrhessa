import { readFileSync, renameSync, writeFileSync } from "node:fs";

export class SpendCapReached extends Error {
  override name = "SpendCapReached";
}

/**
 * Hard daily limit on LLM spend, in micro-dollars, kept in a file across restarts. The most a
 * call could cost is set aside before it is made.
 */
export function spendGuard(path: string, capMicroUsd: number, now: () => number = Date.now) {
  // NaN would compare false with everything, which is no cap at all.
  if (!(capMicroUsd >= 0)) throw new Error("the daily LLM spend cap is not a number");
  const today = () => new Date(now()).toISOString().slice(0, 10);

  function spent(): number {
    try {
      const saved = JSON.parse(readFileSync(path, "utf8")) as { day: string; spent: number };
      if (!Number.isFinite(saved.spent)) throw new Error("spend file is damaged");
      return saved.day === today() ? saved.spent : 0;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return 0;
      throw error;
    }
  }

  const save = (value: number) => {
    writeFileSync(`${path}.tmp`, JSON.stringify({ day: today(), spent: value }));
    renameSync(`${path}.tmp`, path);
  };

  return {
    spent,
    /** Returns a function that replaces the reservation with the real cost. */
    reserve(worstCase: number): (actual: number) => void {
      const day = today();
      const before = spent();
      if (before + worstCase > capMicroUsd) throw new SpendCapReached("daily LLM spend cap");
      save(before + worstCase);
      return (actual) => {
        // After midnight the reservation belongs to a day that is over.
        if (today() === day) save(spent() - worstCase + actual);
      };
    },
  };
}
