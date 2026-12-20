import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { addressOf, publicKeyOf } from "@arrhessa/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  createLimiter,
  createTopup,
  DEFAULTS,
  type Sender,
  type TopupOptions,
} from "../lib/topup.ts";
import { topupNotice } from "../lib/topup-notice.ts";

const address = (n: number) => addressOf(publicKeyOf(new Uint8Array(32).fill(n)));
let folder: string;
let sent: string[];
let outcome: "ok" | "rejected" | "lost";
let found: "ok" | "failed" | "unknown";
let time: number;
let held: bigint;
let tip: number;

const sender: Sender = {
  balance: async () => held,
  height: async () => tip,
  async sign(to) {
    return {
      hash: `H${sent.length}`,
      expires: tip + 100,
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
    // One ME ID for each address, unless a test says otherwise.
    meId: async (to) => to,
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
  tip = 500;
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
    expect(await make({ meId: async () => null })(address(1))).toBe("no_me_id");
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

  it("does not send again while the chain has not passed the transfer's last block", async () => {
    outcome = "lost";
    await make()(address(1));
    outcome = "ok";
    // A halted chain: hours go by, no blocks do, and the transfer is still waiting.
    time += 6 * 3600_000;
    expect(await make()(address(1))).toBe("pending");
    tip = 601;
    expect(await make()(address(1))).toBe("sent");
  });

  it("turns requests away once too many are waiting", async () => {
    let release = () => {};
    const held = new Promise<void>((done) => (release = done));
    const topup = make({ meId: () => held.then(() => null) });
    const waiting = Array.from({ length: 10 }, (_, i) => topup(address(i + 1)));
    expect(await topup(address(20))).toBe("busy");
    release();
    expect(await Promise.all(waiting)).toEqual(Array(10).fill("no_me_id"));
    expect(await topup(address(20))).toBe("no_me_id");
  });

  it("lets one caller ask only so often", () => {
    const allow = createLimiter(3, 60_000, () => time);
    expect([1, 2, 3, 4].map(() => allow("a"))).toEqual([true, true, true, false]);
    expect(allow("b")).toBe(true);
    time += 60_000;
    expect(allow("a")).toBe(true);
  });

  it("sends people to the faucet only when its own top-up cannot pay them", () => {
    for (const result of ["empty", "daily_cap", "already", "not_configured"]) {
      expect(topupNotice(result).byHand).toBe(true);
    }
    expect(topupNotice("empty").text).toContain("try again later");
    // A refused transfer, such as a clash with the wallet's other sends, passes on a retry.
    for (const result of ["failed", "busy", "chain_unreachable"]) {
      expect(topupNotice(result)).toEqual({
        text: "The top-up did not go through yet. Retry in a moment.",
        byHand: false,
      });
    }
  });

  it("pays each ME ID once, whichever of its wallets asks", async () => {
    const meId = async () => "2612000000001";
    const topup = make({ meId });
    expect(await topup(address(1))).toBe("sent");
    expect(await topup(address(2))).toBe("id_already");
    expect(await make({ meId })(address(2))).toBe("id_already");
    expect(sent).toEqual([address(1)]);
  });

  it("counts a transfer that may still land against its ME ID", async () => {
    const topup = make({ meId: async () => "2612000000001" });
    outcome = "lost";
    await topup(address(1));
    outcome = "ok";
    expect(await topup(address(2))).toBe("id_already");
    expect(sent).toEqual([]);
  });

  it("looks up the ME ID behind a top-up recorded without one", async () => {
    const old = { hash: "H", amount: "10", at: time - 86_400_000, sent: true };
    await writeFile(join(folder, "topups.json"), JSON.stringify({ [address(1)]: old }));
    const topup = make({ meId: async () => "2612000000001" });
    expect(await topup(address(2))).toBe("id_already");
    const saved = JSON.parse(await readFile(join(folder, "topups.json"), "utf8"));
    expect(saved[address(1)].did).toBe("2612000000001");
  });

  it("gives 16 new users a day unless told otherwise", () => {
    expect(DEFAULTS.dailyCap).toBe(400_000_000n);
    expect(DEFAULTS.dailyCap / DEFAULTS.amount).toBe(16n);
  });

  it("tells a second wallet of one ME ID why, and offers the faucet", () => {
    expect(topupNotice("id_already")).toMatchObject({ byHand: true });
    expect(topupNotice("id_already").text).toContain("Your ME ID already had its free top-up");
  });

  it("reports an outage instead of refusing", async () => {
    const down = () => Promise.reject(new Error("down"));
    expect(await make({ meId: down })(address(1))).toBe("chain_unreachable");
  });
});
