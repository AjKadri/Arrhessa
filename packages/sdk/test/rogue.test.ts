import { decodeIouHeader, type ContractClient, type Passport } from "@arrhessa/core";
import { describe, expect, it } from "vitest";
import { memoryStore, rogueRun, RogueImpossible, type RogueStep } from "../src/index.ts";

const key = new Uint8Array(32).fill(7);
const chain = { chainId: "test-1", contract: "me1contract" };
const PRICE = 1_000_000n;

function client(overrides: Partial<Passport> = {}): ContractClient {
  const passport: Passport = {
    passport_id: "1",
    owner: "me1owner",
    owner_did: "1",
    kyc_level: "1",
    agent_pubkey: "",
    status: "active",
    budget_remaining: "3000000",
    bond: "5000000",
    per_call_cap: "1000000",
    daily_cap: "10000000",
    spent_today: "0",
    allowed: [
      { payee: "a", allowance: "4000000" },
      { payee: "b", allowance: "4000000" },
    ],
    strikes: 0,
    ...overrides,
  };
  return {
    passport: async () => passport,
    verify: async () => ({
      passport,
      payee_allowed: true,
      payee_allowance: "4000000",
      settled_cumulative: "0",
      settled_seq: "0",
    }),
    passportByDid: async () => ({ did: "1", strikes: 0, passports: [passport] }),
    execute: async () => ({ events: [] }),
  };
}

const run = (
  c: ContractClient,
  store = memoryStore(),
  extra: { onStep?: (step: RogueStep) => void; fail?: string } = {},
) => {
  const seen: { url: string; iou: ReturnType<typeof decodeIouHeader> }[] = [];
  const send = (async (url: string, init: RequestInit) => {
    seen.push({ url, iou: decodeIouHeader(new Headers(init.headers).get("x-iou")!) });
    if (url === extra.fail) throw new Error("offline");
    return Response.json({ result: "ok" });
  }) as typeof fetch;
  return {
    seen,
    done: rogueRun({
      client: c,
      passportId: "1",
      chain,
      agentKey: key,
      store,
      price: PRICE,
      calls: [
        { url: "http://api/a", payee: "a", body: {} },
        { url: "http://api/b", payee: "b", body: {} },
      ],
      fetch: send,
      ...(extra.onStep && { onStep: extra.onStep }),
    }),
  };
};

describe("rogueRun", () => {
  it("signs two IOUs that each fit the vault and together do not", async () => {
    const { seen, done } = run(client());
    const result = await done;
    // Vault holds 3 calls. Each payee is owed 2: 2 <= 3 alone, 4 > 3 together.
    expect(result.units).toBe(2n);
    expect(seen.map((s) => [s.iou.payee, s.iou.seq, s.iou.cumulativeAmount])).toEqual([
      ["a", 2n, 2n * PRICE],
      ["b", 2n, 2n * PRICE],
    ]);
    expect(result.responses.map((r) => r.status)).toEqual([200, 200]);
  });

  it("continues from what the store already holds", async () => {
    const store = memoryStore();
    await store.update('["test-1","me1contract","1"]', () => ({
      a: { seq: 1n, cumulative: PRICE },
    }));
    const { seen, done } = run(client({ budget_remaining: "5000000" }), store);
    await done;
    // 1 already owed, so 4 free: each payee is owed 3 more or fewer; seq jumps by the units.
    expect(seen[0]!.iou.seq).toBeGreaterThan(1n);
    expect(seen[0]!.iou.cumulativeAmount).toBe(PRICE + (seen[0]!.iou.seq - 1n) * PRICE);
  });

  it("refuses when other limits keep the two IOUs from outrunning the vault", async () => {
    const roomy = client({ budget_remaining: "9000000" });
    await expect(run(roomy).done).rejects.toBeInstanceOf(RogueImpossible);
  });

  it("says so when the passport has nothing left to overspend", async () => {
    const spent = client({ budget_remaining: "0" });
    await expect(run(spent).done).rejects.toThrow("already spent its budget or its daily limit");
  });

  it("says the budget is used up when less than one call is free", async () => {
    const store = memoryStore();
    await store.update('["test-1","me1contract","1"]', () => ({
      a: { seq: 3n, cumulative: 3n * PRICE - 1n },
    }));
    await expect(run(client(), store).done).rejects.toThrow(
      "already spent its budget or its daily limit",
    );
  });

  it("reports each step as it really happens: signed, then each API's answer", async () => {
    const steps: string[] = [];
    await run(client(), memoryStore(), {
      onStep: (s) => steps.push(s.type === "signed" ? "signed" : `${s.payee} ${s.status}`),
    }).done;
    expect(steps[0]).toBe("signed");
    expect(steps.slice(1).sort()).toEqual(["a 200", "b 200"]);
  });

  it("reports an API it could not reach as status 0", async () => {
    const steps: string[] = [];
    const { done } = run(client(), memoryStore(), {
      fail: "http://api/b",
      onStep: (s) => s.type === "answered" && steps.push(`${s.payee} ${s.status}`),
    });
    await expect(done).rejects.toThrow("offline");
    expect(steps.sort()).toEqual(["a 200", "b 0"]);
  });
});
