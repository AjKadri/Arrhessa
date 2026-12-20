import { describe, expect, it } from "vitest";
import {
  rogueBlocked,
  rogueProgress,
  rogueStrike,
  slowMeId,
  type RogueState,
} from "../lib/agent-run.ts";

const apis = [
  { payee: "s", name: "Summarise" },
  { payee: "t", name: "Translate" },
];
const base: RogueState = { startedAt: 1_000, startStrikes: 0, apis, answered: {} };
const served = {
  ...base,
  signedAt: 2_000,
  answered: { s: { status: 200, at: 5_000 }, t: { status: 200, at: 6_000 } },
};
const event = (
  type: string,
  attributes: Record<string, string> = {},
  txHash = "AB",
  passportId = "7",
  time = 40_000,
) => ({ type, attributes, txHash, passportId, time });
const struck = [
  event("refused", { reason: "over_daily_cap" }),
  event("strike", { strikes: "1" }),
  event("slashed", { amount: "1000000" }),
];
const view = (
  run: RogueState,
  events = [] as ReturnType<typeof event>[],
  over: { strikes?: number; feedDown?: boolean; now?: number } = {},
) => rogueProgress(run, "7", events, over.strikes ?? 0, over.feedDown ?? false, over.now ?? 10_000);
const states = (run: ReturnType<typeof view>) => run.steps.map((s) => s.state);

describe("rogueProgress", () => {
  it("starts by signing, with the rest waiting", () => {
    const run = view(base);
    expect(run.steps.map((s) => s.label)).toEqual([
      "Signing 2 IOUs",
      "Summarise served",
      "Translate served",
      "Waiting for settlement (about 30 s)",
    ]);
    expect(states(run)).toEqual(["running", "pending", "pending", "pending"]);
    expect(run.running).toBe(true);
  });

  it("ticks each API off as it answers", () => {
    const run = view({ ...served, answered: { t: { status: 200, at: 6_000 } } });
    expect(states(run)).toEqual(["done", "running", "done", "pending"]);
    expect(run.steps[2]).toMatchObject({ from: 2_000, to: 6_000 });
  });

  it("waits for a settlement it has really seen", () => {
    const run = view(served);
    expect(states(run)).toEqual(["done", "done", "done", "running"]);
    expect(run.result).toBeUndefined();
  });

  it("ends with the strike, the amount and the transaction from the feed", () => {
    const run = view({ ...served, endedAt: 36_000 }, struck, { strikes: 1 });
    expect(states(run)).toEqual(["done", "done", "done", "done"]);
    expect(run.running).toBe(false);
    expect(run.steps[3]).toMatchObject({ from: 6_000, to: 36_000 });
    expect(run.result).toEqual({ strikes: 1, paid: "1000000", txHash: "AB", refused: true });
  });

  it("ignores an earlier strike and another passport's", () => {
    const old = [event("strike", { strikes: "1" }), event("strike", { strikes: "2" }, "CD", "8")];
    expect(view({ ...served, startStrikes: 1 }, old, { strikes: 1 }).result).toBeUndefined();
  });

  it("takes the contract's strike count when the feed is down", () => {
    const run = view(served, [], { strikes: 1, feedDown: true });
    expect(run.result).toEqual({ strikes: 1 });
    expect(run.running).toBe(false);
  });

  it("names the API that did not serve, and says nothing was struck", () => {
    const run = view({ ...served, answered: { ...served.answered, t: { status: 502, at: 6e3 } } });
    expect(states(run)).toEqual(["done", "done", "failed", "failed"]);
    expect(run.steps[2]!.note).toBe("Not served (502), so nothing is owed to it.");
    expect(run.steps[3]!.note).toBe("Nothing was struck: both APIs have to serve. Try again.");
    expect(run.running).toBe(false);
  });

  it("puts a failure on the step that was running", () => {
    const run = view({ ...base, failed: { at: 3_000, message: "no key here" } });
    expect(states(run)).toEqual(["failed", "pending", "pending", "pending"]);
    expect(run.steps[0]!.note).toBe("no key here");
    expect(run.running).toBe(false);
  });

  it("says so after three minutes with no settlement, and still takes a late one", () => {
    const late = view(served, [], { now: 6_000 + 181_000 });
    expect(states(late)[3]).toBe("failed");
    expect(late.running).toBe(false);
    expect(view(served, struck, { strikes: 1, now: 500_000 }).result?.strikes).toBe(1);
  });
});

describe("rogueStrike", () => {
  it("is the latest strike number this passport's own history shows", () => {
    expect(rogueStrike(struck, "7")).toBe(1);
    expect(rogueStrike(struck, "8")).toBeUndefined();
    expect(rogueStrike([], "7")).toBeUndefined();
  });
});

describe("slowMeId", () => {
  it("starts at four minutes", () => {
    expect(slowMeId(239)).toBe(false);
    expect(slowMeId(240)).toBe(true);
  });
});

describe("rogueBlocked allowances", () => {
  const passport = { budget_remaining: "11000000", daily_cap: "10000000", spent_today: "0" };

  it("says when the allowances are too small for what is left", () => {
    // 0.10 is free today, so each API would be owed 0.06, past an allowance of 0.05.
    expect(rogueBlocked(passport, 1_000_000n, ["5000000", "5000000"])).toMatch(/allowance/);
    expect(rogueBlocked(passport, 1_000_000n, ["6000000", "6000000"])).toBeUndefined();
    expect(rogueBlocked(passport, 1_000_000n, ["6000000", "5000000"])).toMatch(/allowance/);
  });
});

describe("rogueBlocked", () => {
  const passport = { budget_remaining: "5000000", daily_cap: "10000000", spent_today: "0" };
  const blocked = (over: Partial<typeof passport>) =>
    rogueBlocked({ ...passport, ...over }, 1_000_000n);

  it("leaves the button while a call still fits both limits", () => {
    expect(blocked({})).toBeUndefined();
    expect(blocked({ spent_today: "9000000" })).toBeUndefined();
  });

  it("says when today's cap is used up", () => {
    expect(blocked({ spent_today: "10000000" })).toBe(
      "Today's limit is used up, so there's nothing left to overspend. Try again after 00:00 UTC, or open a new passport.",
    );
    expect(blocked({ spent_today: "9500000" })).toMatch(/^Today's limit/);
  });

  it("does not promise midnight will help an empty budget", () => {
    const empty = blocked({ budget_remaining: "0", spent_today: "10000000" });
    expect(empty).toBe(
      "This passport's budget is used up, so there's nothing left to overspend. Add funds, or open a new passport.",
    );
  });
});
