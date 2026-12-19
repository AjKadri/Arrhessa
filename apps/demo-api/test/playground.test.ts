// The /app playground's two buttons, through SDK, paywall and mock contract, on the passport the
// form creates by default. Expected amounts are worked out by hand from those defaults.
import type { AddressInfo } from "node:net";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseMec } from "@arrhessa/core";
import { MockContract } from "@arrhessa/mock";
import { createSettler, memoryLedger } from "@arrhessa/middleware";
import { agentPassport, arrhessaFetch, memoryStore, rogueRun } from "@arrhessa/sdk";
import { afterEach, expect, it, vi } from "vitest";
import {
  agentKey,
  agentPubkey,
  chainId,
  contract,
} from "../../../packages/middleware/test/helpers.ts";
import { createDemoApi, spendGuard } from "../src/index.ts";
import { stubLlm } from "./setup.ts";
import { DEFAULTS } from "../../web/lib/defaults.ts";

const open: (() => unknown)[] = [];
afterEach(async () => {
  delete stubLlm.fail;
  vi.restoreAllMocks();
  for (const close of open.splice(0)) await close();
});

async function playground(form?: typeof DEFAULTS) {
  // Without a form, the small passport the older cases below work out their amounts on.
  const amount = (mec: string | undefined, otherwise: string) =>
    mec ? parseMec(mec).toString() : otherwise;
  const budget = amount(form?.budget, "5000000");
  const bond = amount(form?.bond, "4000000");
  const folder = await mkdtemp(join(tmpdir(), "arrhessa-"));
  const mock = new MockContract({ chainId, contract, startTime: 1_800_000_000 });
  mock.register("ada", { did: "2612110000001", kycLevel: "1" });
  const funds = BigInt(budget) + BigInt(bond);
  mock.fund("ada", funds);
  await mock.as("ada").execute(
    {
      create_passport: {
        agent_pubkey: agentPubkey,
        budget,
        bond,
        per_call_cap: amount(form?.per_call_cap, "1000000"),
        daily_cap: amount(form?.daily_cap, "5000000"),
        allowed: ["summarise", "translate"].map((payee) => ({
          payee,
          allowance: amount(form?.allowance, "4000000"),
        })),
      },
    },
    funds,
  );
  const client = mock.as("relayer");
  const ledger = memoryLedger();
  const settler = createSettler({ client, ledger });
  const server = createDemoApi({
    client,
    chainId,
    contract,
    ledger,
    settler,
    payees: { summarise: "summarise", translate: "translate" },
    llm: stubLlm,
    spend: spendGuard(join(folder, "spend.json"), 10_000_000),
  }).listen(0, "127.0.0.1");
  await new Promise((done) => server.once("listening", done));
  open.push(
    () => server.close(),
    () => rm(folder, { recursive: true, force: true }),
  );
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const store = memoryStore();
  const chain = { chainId, contract };
  const body = { text: "hi", to: "French" };
  return {
    mock,
    client,
    settler,
    ledger,
    call: async (payee: string) =>
      arrhessaFetch(
        `${url}/${payee}`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        },
        { passport: await agentPassport(client, "1", chain), agentKey, store },
      ),
    rogue: () =>
      rogueRun({
        client,
        passportId: "1",
        chain,
        agentKey,
        store,
        price: 1_000_000n,
        calls: [
          { url: `${url}/summarise`, payee: "summarise", body },
          { url: `${url}/translate`, payee: "translate", body },
        ],
      }),
  };
}

it("4 paid calls then a rogue run: one strike, 0.01 MEC repaid from the bond", async () => {
  const { call, rogue, settler, client } = await playground();
  for (const payee of ["summarise", "translate", "summarise", "translate"]) {
    expect((await call(payee)).status).toBe(200);
  }
  await settler.flush();
  expect((await rogue()).responses.map((r) => r.status)).toEqual([200, 200]);
  await settler.flush();
  expect(await client.passport("1")).toMatchObject({
    strikes: 1,
    budget_remaining: "0",
    bond: "3000000",
  });
});

it("a rogue run the APIs could not serve leaves the passport usable and owing nothing", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const { call, rogue, ledger } = await playground();
  stubLlm.fail = new Error("down");
  expect((await rogue()).responses.map((r) => r.status)).toEqual([502, 502]);
  delete stubLlm.fail;
  expect((await call("summarise")).status).toBe(200);
  // One served call is owed: 0.01 MEC, not the rogue run's amount on top.
  expect(ledger.entries()).toMatchObject([{ payee: "summarise", cumulative: "1000000" }]);
});

// Adding funds leaves the vault above what the daily cap still allows: 0.03 against 0.01 left.
// The rogue run then overspends the day: 0.01 to each API, the second refused, repaid by the bond.
it("a rogue run after adding funds overspends the daily cap instead", async () => {
  const { call, rogue, settler, client, mock } = await playground();
  for (const payee of ["summarise", "translate", "summarise", "translate"]) await call(payee);
  await settler.flush();
  mock.fund("ada", 2_000_000n);
  await mock.as("ada").execute({ deposit: { passport_id: "1", target: "budget" } }, 2_000_000n);
  expect((await rogue()).responses.map((r) => r.status)).toEqual([200, 200]);
  await settler.flush();
  expect(await client.passport("1")).toMatchObject({
    strikes: 1,
    budget_remaining: "2000000",
    bond: "3000000",
  });
});

// The create form's passport. In MEC, a call costs 0.01; budget 0.09, bond 0.05, daily cap 0.10,
// 0.05 allowance for each API (budget + bond = 0.14, within the 0.15 the top-up can spare).
//
// rogueRun promises each API `units` calls, where units = floor(short / (2 x price)) + 1 and
// short = min(budget left, daily cap left). Each must fit its API's allowance and `short`; the two
// together must not fit `short`. A daily cap above the budget keeps the budget the binding limit.
const eightCalls = async (p: Awaited<ReturnType<typeof playground>>) => {
  for (let i = 0; i < 8; i++) {
    expect((await p.call(i % 2 ? "translate" : "summarise")).status).toBe(200);
  }
};

it("default passport: the form's amounts stay within 0.15 MEC and the day outlasts the budget", () => {
  expect(parseMec(DEFAULTS.budget) + parseMec(DEFAULTS.bond)).toBeLessThanOrEqual(15_000_000n);
  expect(parseMec(DEFAULTS.daily_cap)).toBeGreaterThan(parseMec(DEFAULTS.budget));
});

for (const settled of [true, false]) {
  const when = settled ? "settled" : "not yet settled";
  it(`default passport: two rounds of paid calls (${when}), then a rogue run`, async () => {
    const p = await playground(DEFAULTS);
    await eightCalls(p); // 0.08 spent, 0.04 with each API
    if (settled) await p.settler.flush();
    // Left: 0.09 - 0.08 = 0.01. units = floor(0.01 / 0.02) + 1 = 1: 0.01 each, 0.02 together.
    expect((await p.rogue()).responses.map((r) => r.status)).toEqual([200, 200]);
    await p.settler.flush();
    // Settled: only the 0.01 past the vault is refused, and the bond pays it: 0.05 - 0.01 = 0.04.
    // Not yet settled: each API's IOU is one running total (0.04 + 0.01), so the first takes 0.05
    // of the budget (0.04 left) and the whole of the second, 0.05, comes from the bond (0 left).
    expect(await p.client.passport("1")).toMatchObject({
      strikes: 1,
      budget_remaining: settled ? "0" : "4000000",
      bond: settled ? "4000000" : "0",
    });
  });
}

it("default passport: a rogue run straight away is repaid in full from the bond", async () => {
  const p = await playground(DEFAULTS);
  // Left: 0.09. units = floor(0.09 / 0.02) + 1 = 5: 0.05 each, which each allowance just holds.
  expect((await p.rogue()).responses.map((r) => r.status)).toEqual([200, 200]);
  await p.settler.flush();
  // The first 0.05 comes from the budget (0.04 left), the second 0.05 from the bond (0 left).
  expect(await p.client.passport("1")).toMatchObject({
    strikes: 1,
    budget_remaining: "4000000",
    bond: "0",
  });
});
