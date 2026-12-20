import { ChainUnreachable, type Passport } from "@arrhessa/core";
import { describe, expect, it } from "vitest";
import {
  dateTime,
  exitButtons,
  passportView,
  txOutcome,
  usedPercent,
} from "../lib/passport-state.ts";

const passport = (over: Partial<Passport> = {}): Passport => ({
  passport_id: "7",
  owner: "me1owner",
  owner_did: "900",
  kyc_level: "1",
  agent_pubkey: "key",
  status: "active",
  budget_remaining: "5000000",
  bond: "4000000",
  per_call_cap: "1000000",
  daily_cap: "5000000",
  spent_today: "0",
  allowed: [],
  strikes: 0,
  ...over,
});
const event = (
  type: string,
  time: number,
  passportId = "7",
  attributes: Record<string, string> = {},
) => ({ type, time, passportId, attributes });

describe("passportView", () => {
  it("is active with nothing to count down", () => {
    expect(passportView(passport(), [])).toEqual({ screen: "active", revoked: false });
  });

  it("opens withdraw at the time the revoke event names", () => {
    const events = [event("revoked", 1_000_000, "7", { withdraw_after: "1600" })];
    expect(passportView(passport({ status: "revoked" }), events)).toEqual({
      screen: "revoked",
      revoked: true,
      opensAt: 1_600_000,
    });
  });

  it("falls back to ten minutes after the revoke", () => {
    const view = passportView(passport({ status: "revoked" }), [event("revoked", 1_000_000)]);
    expect(view.opensAt).toBe(1_600_000);
  });

  it("gives no time when the revoke has not reached the feed", () => {
    expect(passportView(passport({ status: "revoked" }), [])).toEqual({
      screen: "revoked",
      revoked: true,
    });
  });

  it("ignores another passport's revoke", () => {
    expect(passportView(passport(), [event("revoked", 1, "8")]).revoked).toBe(false);
  });

  it("is frozen and not yet revoked, so there is no countdown", () => {
    const events = [event("frozen", 2_000_000, "3", { owner_did: "900" })];
    expect(passportView(passport({ status: "frozen" }), events)).toEqual({
      screen: "frozen",
      revoked: false,
    });
  });

  it("waits for the later of the revoke and the freeze, even a freeze on a sibling passport", () => {
    const events = [
      event("frozen", 2_000_000, "3", { owner_did: "900" }),
      event("revoked", 1_000_000, "7", { withdraw_after: "1600" }),
    ];
    expect(passportView(passport({ status: "frozen" }), events)).toEqual({
      screen: "frozen",
      revoked: true,
      opensAt: 2_600_000,
    });
  });

  it("ignores another owner's freeze", () => {
    const events = [
      event("frozen", 9_000_000, "3", { owner_did: "111" }),
      event("revoked", 1_000_000, "7", { withdraw_after: "1600" }),
    ];
    expect(passportView(passport({ status: "frozen" }), events).opensAt).toBe(1_600_000);
  });

  it("is withdrawn once the event says so, frozen or not", () => {
    const empty = { budget_remaining: "0", bond: "0" };
    for (const status of ["revoked", "frozen"] as const) {
      expect(passportView(passport({ status, ...empty }), [event("withdrawn", 1)])).toEqual({
        screen: "withdrawn",
        revoked: true,
      });
    }
  });

  it("is withdrawn when a revoked passport holds nothing", () => {
    const p = passport({ status: "revoked", budget_remaining: "0", bond: "0" });
    expect(passportView(p, []).screen).toBe("withdrawn");
  });

  it("is still active when it has merely spent everything", () => {
    const p = passport({ budget_remaining: "0", bond: "0" });
    expect(passportView(p, []).screen).toBe("active");
  });
});

describe("usedPercent", () => {
  it("is the share of the daily cap", () => {
    expect(usedPercent("2000000", "5000000")).toBe(40);
  });
  it("never passes 100, and a zero cap reads as full", () => {
    expect(usedPercent("9000000", "5000000")).toBe(100);
    expect(usedPercent("0", "0")).toBe(100);
  });
});

describe("dateTime", () => {
  it("reads like Dec 17, 14:24 UTC, wherever the reader is", () => {
    expect(dateTime(Date.UTC(2026, 11, 17, 14, 24))).toBe("Dec 17, 14:24 UTC");
    expect(dateTime(Date.UTC(2026, 0, 31, 23, 7))).toBe("Jan 31, 23:07 UTC");
  });
});

describe("exitButtons", () => {
  const revoked = { screen: "revoked", revoked: true } as const;
  const frozen = { screen: "frozen", revoked: false } as const;
  const feedUp = { feedDown: false, waitedLong: false };

  it("offers only Revoke on an active passport", () => {
    expect(exitButtons({ screen: "active", revoked: false }, 0, feedUp)).toEqual({
      revoke: true,
      withdraw: "hidden",
    });
  });

  it("holds Withdraw until the feed says when the wait ends", () => {
    expect(exitButtons(revoked, 0, feedUp).withdraw).toBe("disabled");
  });

  it("holds it through the countdown and opens it after", () => {
    const known = { ...revoked, opensAt: 1 };
    expect(exitButtons(known, 30, feedUp).withdraw).toBe("disabled");
    expect(exitButtons(known, 0, feedUp).withdraw).toBe("open");
  });

  it("never traps the money: it opens when the feed is down or stays silent", () => {
    expect(exitButtons(revoked, 0, { feedDown: true, waitedLong: false }).withdraw).toBe("open");
    expect(exitButtons(revoked, 0, { feedDown: false, waitedLong: true }).withdraw).toBe("open");
  });

  it("offers both on a frozen passport whose revoke cannot be known", () => {
    expect(exitButtons(frozen, 0, { feedDown: true, waitedLong: false })).toEqual({
      revoke: true,
      withdraw: "open",
    });
    expect(exitButtons(frozen, 0, feedUp)).toEqual({ revoke: true, withdraw: "hidden" });
  });
});

describe("txOutcome", () => {
  it("confirms what was sent or can be read back", () => {
    expect(txOutcome(true, false, undefined)).toBe("confirmed");
    expect(txOutcome(false, true, new ChainUnreachable("late"))).toBe("confirmed");
  });

  it("offers no retry for a transaction that may still land", () => {
    const unseen = new ChainUnreachable("transaction AB was not seen on chain");
    expect(txOutcome(false, false, unseen)).toBe("unsure");
  });

  it("fails what the chain refused", () => {
    expect(txOutcome(false, false, new Error("insufficient funds"))).toBe("failed");
  });
});
