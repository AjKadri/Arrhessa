import { describe, expect, it } from "vitest";
import { callsDue, canRefill, DEFAULT_SCHEDULE as s, hours, rogueDue } from "../src/plan.ts";

const at = (iso: string) => new Date(`${iso}:00Z`);

describe("callsDue", () => {
  it("makes calls once in each active hour", () => {
    expect(callsDue(at("2026-12-16T09:05"), {}, s)).toBe(1);
    expect(callsDue(at("2026-12-16T09:35"), { lastCallHour: "2026-12-16T09" }, s)).toBe(0);
    expect(callsDue(at("2026-12-16T10:00"), { lastCallHour: "2026-12-16T09" }, s)).toBe(1);
  });
  it("sleeps outside the active hours", () => {
    expect(callsDue(at("2026-12-16T03:00"), {}, s)).toBe(0);
    expect(callsDue(at("2026-12-16T19:00"), {}, s)).toBe(0);
  });
});

describe("how long the money lasts", () => {
  it("makes 12 paid calls a day, 3.12 MEC over the 26 days to Jan 15", () => {
    let calls = 0;
    for (let h = 0; h < 24; h++) {
      calls += callsDue(at(`2026-12-21T${String(h).padStart(2, "0")}:00`), {}, s);
    }
    expect(calls).toBe(12);
    expect(BigInt(calls * 26) * 1_000_000n).toBe(312_000_000n);
  });
  it("refills the vault while the wallet keeps 0.1 MEC for gas", () => {
    expect(canRefill(60_000_000n, 50_000_000n)).toBe(true);
    expect(canRefill(59_999_999n, 50_000_000n)).toBe(false);
  });
});

describe("rogueDue", () => {
  it("goes rogue once a day, after the rogue hour", () => {
    expect(rogueDue(at("2026-12-16T13:59"), {}, 0, s)).toBe(false);
    expect(rogueDue(at("2026-12-16T14:00"), {}, 0, s)).toBe(true);
    expect(rogueDue(at("2026-12-16T16:00"), { lastRogueDay: "2026-12-16" }, 1, s)).toBe(false);
    expect(rogueDue(at("2026-12-17T14:00"), { lastRogueDay: "2026-12-16" }, 1, s)).toBe(true);
  });
  it("stops before a strike would freeze the owner's DID", () => {
    expect(rogueDue(at("2026-12-18T14:00"), { lastRogueDay: "2026-12-17" }, 2, s)).toBe(false);
  });
});

describe("hours", () => {
  it("reads a range or one hour", () => {
    expect(hours("7-18")).toEqual([7, 18]);
    expect(hours("5")).toEqual([5, 5]);
    expect(() => hours("18-7")).toThrow();
    expect(() => hours("x")).toThrow();
  });
});
