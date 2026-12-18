// The /app playground's two buttons, through SDK, paywall and mock contract, on the passport the
// form creates by default. Expected amounts are worked out by hand from those defaults.
import type { AddressInfo } from "node:net";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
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

const open: (() => unknown)[] = [];
afterEach(async () => {
  delete stubLlm.fail;
  vi.restoreAllMocks();
  for (const close of open.splice(0)) await close();
});

async function playground() {
  const folder = await mkdtemp(join(tmpdir(), "arrhessa-"));
  const mock = new MockContract({ chainId, contract, startTime: 1_800_000_000 });
  mock.register("ada", { did: "2612110000001", kycLevel: "1" });
  mock.fund("ada", 9_000_000n);
  await mock.as("ada").execute(
    {
      create_passport: {
        agent_pubkey: agentPubkey,
        budget: "5000000",
        bond: "4000000",
        per_call_cap: "1000000",
        daily_cap: "5000000",
        allowed: ["summarise", "translate"].map((payee) => ({ payee, allowance: "4000000" })),
      },
    },
    9_000_000n,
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
