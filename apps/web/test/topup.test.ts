import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { addressOf, publicKeyOf } from "@arrhessa/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createTopup, type Sender, type TopupOptions } from "../lib/topup.ts";

const address = (n: number) => addressOf(publicKeyOf(new Uint8Array(32).fill(n)));
let folder: string;
let sent: string[];
let outcome: "ok" | "rejected" | "lost";
let found: "ok" | "failed" | "unknown";
let time: number;
let held: bigint;

const sender: Sender = {
  balance: async () => held,
  async sign(to) {
    return {
      hash: `H${sent.length}`,
      async broadcast() {
        if (outcome === "lost") throw new Error("timeout");
        if (outcome === "ok") sent.push(to);
        return outcome === "ok";
      },
    };
  },
  find: async () => found,
};

const make = (over: Partial<TopupOptions> = {}) =>
  createTopup({
    file: join(folder, "topups.json"),
    amount: 10n,
    dailyCap: 20n,
    hasMeId: async () => true,
    sender,
    now: () => time,
    ...over,
  });

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "arrhessa-"));
  sent = [];
  outcome = "ok";
  found = "unknown";
  held = 1_000_000n;
  time = Date.parse("2026-12-11T10:00:00Z");
});
afterEach(() => rm(folder, { recursive: true, force: true }));

describe("top-up", () => {
  it("sends once per address, across double clicks and restarts", async () => {
    const topup = make();
    const both = await Promise.all([topup(address(1)), topup(address(1))]);
    expect(both).toEqual(["sent", "already"]);
    expect(await make()(address(1))).toBe("already");
    expect(sent).toHaveLength(1);
  });

  it("refuses an address with no ME ID or a bad address", async () => {
    expect(await make({ hasMeId: async () => false })(address(1))).toBe("no_me_id");
    for (const bad of ["", "me1nope", "cosmos1qypqxpq9qcrsszg2pvxq6rs0zqg3yyc5lzv7xu"]) {
      expect(await make()(bad)).toBe("bad_address");
    }
    expect(sent).toEqual([]);
  });

  it("stops at the daily cap and opens again the next day", async () => {
    const topup = make();
    await topup(address(1));
    await topup(address(2));
    expect(await topup(address(3))).toBe("daily_cap");
    time += 86_400_000;
    expect(await topup(address(3))).toBe("sent");
  });

  it("allows a retry after a rejected transfer", async () => {
    outcome = "rejected";
    expect(await make()(address(1))).toBe("failed");
    outcome = "ok";
    expect(await make()(address(1))).toBe("sent");
  });

  it("does not send again while a lost transfer may still land", async () => {
    outcome = "lost";
    expect(await make()(address(1))).toBe("pending");
    outcome = "ok";
    expect(await make()(address(1))).toBe("pending");
    found = "ok";
    expect(await make()(address(1))).toBe("already");
    expect(sent).toEqual([]);
  });

  it("says the wallet is empty instead of sending a transfer it cannot pay", async () => {
    // 10 to send and 10000 for the fee.
    held = 10_009n;
    expect(await make()(address(1))).toBe("empty");
    expect(sent).toEqual([]);
    held = 10_010n;
    expect(await make()(address(1))).toBe("sent");
  });

  it("reports an outage instead of refusing", async () => {
    const down = () => Promise.reject(new Error("down"));
    expect(await make({ hasMeId: down })(address(1))).toBe("chain_unreachable");
  });
});
