import { describe, expect, it } from "vitest";
import { callsDue, DEFAULT_SCHEDULE as s, hours, rogueDue } from "../src/plan.ts";

const at = (iso: string) => new Date(`${iso}:00Z`);

describe("callsDue", () => {
  it("makes calls once in each active hour", () => {
    expect(callsDue(at("2026-12-16T09:05"), {}, s)).toBe(2);
    expect(callsDue(at("2026-12-16T09:35"), { lastCallHour: "2026-12-16T09" }, s)).toBe(0);
    expect(callsDue(at("2026-12-16T10:00"), { lastCallHour: "2026-12-16T09" }, s)).toBe(2);
  });
  it("sleeps outside the active hours", () => {
    expect(callsDue(at("2026-12-16T03:00"), {}, s)).toBe(0);
    expect(callsDue(at("2026-12-16T19:00"), {}, s)).toBe(0);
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
