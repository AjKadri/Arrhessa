import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { arrhessaFetch, ChallengeRefused, indexedDbStore, memoryStore } from "../src/index.ts";
import { fileStore } from "../src/node.ts";
import { agentKey, passport, PRICE, startServer } from "./server.ts";

let server: Awaited<ReturnType<typeof startServer>>;
let folder: string;

beforeEach(async () => {
  server = await startServer();
  folder = await mkdtemp(join(tmpdir(), "arrhessa-"));
});
afterEach(async () => {
  server.close();
  await rm(folder, { recursive: true, force: true });
});

const call = (store = memoryStore(), payee = "summarise") =>
  arrhessaFetch(`${server.url}/${payee}`, {}, { passport, agentKey, store });
const seqs = () => server.received.map((iou) => iou.seq);
const range = (n: number) => Array.from({ length: n }, (_, i) => BigInt(i + 1));

describe("arrhessaFetch", () => {
  it("makes 20 paid calls with unique seqs and the right cumulative", async () => {
    const store = fileStore(join(folder, "state.json"));
    const statuses: number[] = [];
    for (let i = 0; i < 10; i++) statuses.push((await call(store)).status);
    const parallel = await Promise.all(Array.from({ length: 10 }, () => call(store)));
    statuses.push(...parallel.map((r) => r.status));

    expect(statuses).toEqual(Array(20).fill(200));
    expect(seqs()).toEqual(range(20));
    expect(server.received.map((i) => i.cumulativeAmount)).toEqual(range(20).map((n) => n * PRICE));
    expect(server.accepted.get("summarise")?.cumulativeAmount).toBe(20_000_000n);
    console.log(
      `20 paid calls: seqs ${seqs().join(",")}; final cumulative ${
        server.accepted.get("summarise")?.cumulativeAmount
      }`,
    );
  });

  it("counts each payee separately", async () => {
    const store = memoryStore();
    for (const payee of ["summarise", "translate", "summarise"]) await call(store, payee);
    expect(server.accepted.get("summarise")).toMatchObject({ seq: 2n });
    expect(server.accepted.get("translate")).toMatchObject({ seq: 1n, cumulativeAmount: PRICE });
  });

  it("does not charge a refused call to a later one, and does not reuse its seq", async () => {
    const store = memoryStore();
    await call(store);
    server.reject = "over_allowance";
    expect((await call(store)).status).toBe(402);
    server.reject = undefined;
    expect((await call(store)).status).toBe(200);
    expect(seqs()).toEqual([1n, 2n, 3n]);
    expect(server.accepted.get("summarise")?.cumulativeAmount).toBe(2n * PRICE);
  });

  it("keeps the price counted when the outcome is unknown", async () => {
    const store = memoryStore();
    server.onPayment = () => {
      server.onPayment = undefined;
      server.close();
      return true;
    };
    await expect(call(store)).rejects.toThrow();
    server = await startServer();
    await call(store);
    expect(seqs()).toEqual([2n]);
    expect(server.received[0]?.cumulativeAmount).toBe(2n * PRICE);
  });

  it.each([
    ["a price over the per-call cap", { perCallCap: PRICE - 1n }],
    ["an unlisted payee", { payees: ["translate"] }],
    ["another contract", { contract: "me1other" }],
    ["another chain", { chainId: "other-1" }],
  ])("signs nothing for %s", async (_name, change) => {
    const attempt = arrhessaFetch(
      `${server.url}/summarise`,
      {},
      { passport: { ...passport, ...change }, agentKey, store: memoryStore() },
    );
    await expect(attempt).rejects.toThrow(ChallengeRefused);
    expect(server.received).toHaveLength(0);
  });

  it("returns other responses untouched", async () => {
    const answer = new Response("pay by card", { status: 402 });
    const response = await arrhessaFetch(
      "http://x.test/",
      {},
      { passport, agentKey, store: memoryStore(), fetch: async () => answer },
    );
    expect(response).toBe(answer);
  });
});

describe("total unsettled spend", () => {
  const limited = (over: object, settled: Record<string, bigint> = {}) => ({
    ...passport,
    limits: async () => ({
      budgetRemaining: 3n * PRICE,
      dailyCap: 100n * PRICE,
      spentToday: 0n,
      ...over,
      settled,
    }),
  });

  it.each<[string, object]>([
    ["vault", {}],
    ["daily cap", { budgetRemaining: 100n * PRICE, dailyCap: 4n * PRICE, spentToday: PRICE }],
  ])("counts both payees against the %s", async (name, over) => {
    const options = { passport: limited(over), agentKey, store: memoryStore() };
    const send = (payee: string) => arrhessaFetch(`${server.url}/${payee}`, {}, options);
    const results = await Promise.allSettled(
      ["summarise", "translate", "summarise", "translate", "summarise"].map(send),
    );
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(3);
    for (const r of results) {
      if (r.status === "rejected") expect(r.reason).toBeInstanceOf(ChallengeRefused);
    }
    expect(server.received).toHaveLength(3);
    await expect(send("translate")).rejects.toThrow(name);
  });

  it("frees room once the contract shows a settlement", async () => {
    const store = memoryStore();
    const run = (settled: Record<string, bigint>, budgetRemaining: bigint) =>
      arrhessaFetch(
        `${server.url}/translate`,
        {},
        { passport: limited({ budgetRemaining }, settled), agentKey, store },
      );
    await run({}, 2n * PRICE);
    await run({}, 2n * PRICE);
    await expect(run({}, 2n * PRICE)).rejects.toThrow(ChallengeRefused);
    expect((await run({ translate: 2n * PRICE }, PRICE)).status).toBe(200);
    expect(seqs()).toEqual([1n, 2n, 3n]);
  });

  it("holds across IndexedDB tabs, and a refusal stores nothing", async () => {
    const name = `limit-${Math.random()}`;
    const one = (payee: string) =>
      arrhessaFetch(
        `${server.url}/${payee}`,
        {},
        {
          passport: limited({ budgetRemaining: PRICE }),
          agentKey,
          store: indexedDbStore(name),
        },
      );
    const results = await Promise.allSettled([one("summarise"), one("translate")]);
    expect(results.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"]);
    await expect(one("summarise")).rejects.toThrow(ChallengeRefused);
    expect(server.received).toHaveLength(1);
  });
});

describe("stores", () => {
  it("never reuses a seq when the agent process is killed mid-call", async () => {
    const file = join(folder, "state.json");
    const script = fileURLToPath(new URL("./crash-agent.ts", import.meta.url));
    const agent = (calls: number, killAt?: number) =>
      new Promise<string | number | null>((resolve, reject) => {
        let seen = 0;
        let errors = "";
        const child = spawn(process.execPath, [script, server.url, file, String(calls)]);
        child.stderr.on("data", (chunk) => (errors += chunk));
        server.onPayment = () => {
          if (++seen !== killAt) return false;
          // The IOU is out but no answer has arrived.
          child.kill("SIGKILL");
          return true;
        };
        child.on("exit", (code, signal) => {
          if (code) reject(new Error(errors));
          else resolve(signal ?? code);
        });
      });

    expect(await agent(10, 4)).toBe("SIGKILL");
    expect(await agent(10, 3)).toBe("SIGKILL");
    expect(await agent(5)).toBe(0);

    expect(seqs()).toEqual(range(12));
    expect(new Set(seqs()).size).toBe(seqs().length);
    expect(server.accepted.get("summarise")?.cumulativeAmount).toBe(12n * PRICE);
    console.log(
      `crash-and-resume: killed after seq 4 and seq 7, seqs received ${seqs().join(",")}; none reused`,
    );
  }, 30_000);

  it("refuses a damaged state file instead of starting again", async () => {
    const file = join(folder, "state.json");
    await writeFile(file, '{"half');
    await expect(call(fileStore(file))).rejects.toThrow();
    expect(server.received).toHaveLength(0);
    expect(await readFile(file, "utf8")).toBe('{"half');
  });

  it("IndexedDB keeps counting after a reload and never hands out a seq twice", async () => {
    const name = `test-${Math.random()}`;
    await Promise.all([call(indexedDbStore(name)), call(indexedDbStore(name), "translate")]);
    const tabs = [indexedDbStore(name), indexedDbStore(name)];
    const states = await Promise.all(
      Array.from({ length: 10 }, (_, i) =>
        tabs[i % 2]!.update("k", (s) => ({
          p: { seq: (s.p?.seq ?? 0n) + 1n, cumulative: 0n },
        })),
      ),
    );
    expect(states.map((s) => s.p!.seq).sort((a, b) => Number(a - b))).toEqual(range(10));
    await call(indexedDbStore(name));
    expect(server.accepted.get("summarise")).toMatchObject({ seq: 2n });
  });
});
