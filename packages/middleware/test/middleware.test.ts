import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { secp256k1 } from "@noble/curves/secp256k1.js";
import { decodeIouHeader, encodeIouHeader, type ContractClient } from "@arrhessa/core";
import { afterEach, describe, expect, it } from "vitest";
import { arrhessa, createSettler, fileLedger, memoryLedger } from "../src/index.ts";
import { api, chain, chainId, contract, header, PRICE } from "./helpers.ts";

const open: Array<() => void> = [];
afterEach(() => open.splice(0).forEach((close) => close()));
async function start(...args: Parameters<typeof api>) {
  const server = await api(...args);
  open.push(server.close);
  return server;
}

function highS(value: string) {
  const iou = decodeIouHeader(value);
  const { r, s } = secp256k1.Signature.fromBytes(iou.signature, "compact");
  const signature = new secp256k1.Signature(r, secp256k1.Point.Fn.ORDER - s).toBytes("compact");
  return encodeIouHeader({ ...iou, signature });
}

describe("what a call added", () => {
  it("is reported as the IOU's increase, not the price", async () => {
    const added: string[] = [];
    const paywall = arrhessa({
      price: PRICE,
      payee: "summarise",
      client: (await chain()).as("relayer"),
      chainId,
      contract,
      ledger: memoryLedger(),
      onAccept: (call) => added.push(call.amount),
    });
    const server = createServer((req, res) => void paywall(req, res, () => res.end("done")));
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    open.push(() => server.close());
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
    const pay = (seq: bigint, total: bigint) =>
      fetch(url, { headers: { "x-iou": header(seq, total) } });
    await pay(1n, PRICE);
    // Five calls' worth in one IOU, as a rogue run signs.
    await pay(6n, 6n * PRICE);
    expect(added).toEqual([String(PRICE), String(5n * PRICE)]);
  });
});

describe("paywall refusals", () => {
  it.each<[string, string]>([
    ["bad_signature", highS(header(1n, PRICE))],
    ["bad_signature", "not-base64!"],
    ["wrong_payee", header(1n, PRICE, { payee: "translate" })],
    ["wrong_chain", header(1n, PRICE, { chainId: "other-1" })],
    ["wrong_chain", header(1n, PRICE, { contract: "me1other" })],
    ["stale_seq", header(0n, PRICE)],
    ["underpaid", header(1n, PRICE - 1n)],
    ["over_cap", header(1n, PRICE + 1n)],
  ])("%s", async (reason, value) => {
    const { call, ledger } = await start((await chain()).as("relayer"));
    expect(await call(value)).toMatchObject({ status: 402, reason });
    expect(ledger.entries()).toEqual([]);
  });

  it("refuses a replayed IOU", async () => {
    const { call } = await start((await chain()).as("relayer"));
    expect((await call(header(1n, PRICE))).status).toBe(200);
    expect(await call(header(1n, PRICE))).toMatchObject({ reason: "stale_seq" });
  });

  it("serves one of two requests racing with the same IOU", async () => {
    const { call } = await start((await chain()).as("relayer"));
    const results = await Promise.all([call(header(1n, PRICE)), call(header(1n, PRICE))]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 402]);
  });

  it("stops at the payee's allowance until a settlement frees it", async () => {
    const mock = await chain("2000000");
    const { call, settler } = await start(mock.as("relayer"));
    await call(header(1n, PRICE));
    await call(header(2n, 2n * PRICE));
    expect(await call(header(3n, 3n * PRICE))).toMatchObject({ reason: "over_allowance" });
    await settler.flush();
    expect((await call(header(3n, 3n * PRICE))).status).toBe(200);
  });

  it("sees a revoke within the 5 second cache", async () => {
    const mock = await chain();
    const { call, clock } = await start(mock.as("relayer"));
    await call(header(1n, PRICE));
    await mock.as("ada").execute({ revoke: { passport_id: "1" } });
    clock.time = 5000;
    expect(await call(header(2n, 2n * PRICE))).toMatchObject({ reason: "revoked" });
  });

  it("does not serve when the chain is unreachable", async () => {
    const down = {
      verify: () => Promise.reject(new Error("ECONNREFUSED")),
    } as unknown as ContractClient;
    const { call } = await start(down);
    expect((await call(header(1n, PRICE))).status).toBe(503);
  });

  it("does not charge for a call the handler failed", async () => {
    const { call, clock, ledger } = await start((await chain()).as("relayer"));
    clock.status = 503;
    const failed = await call(header(1n, PRICE));
    expect(failed.headers.get("x-iou-released")).toBe("1");
    expect(ledger.entries()).toEqual([]);
    clock.status = 200;
    expect((await call(header(2n, PRICE))).headers.get("x-iou-accepted")).toBe("2");
  });
});

describe("settler", () => {
  it("settles after 2 minutes", async () => {
    const mock = await chain();
    const { call, ledger } = await start(mock.as("relayer"));
    await call(header(1n, PRICE));
    const settlerAt = (time: number) =>
      createSettler({ client: mock.as("relayer"), ledger, now: () => time });
    await settlerAt(119_999).tick();
    expect(mock.balanceOf("summarise")).toBe(0n);
    await settlerAt(120_000).tick();
    expect(mock.balanceOf("summarise")).toBe(PRICE);
  });

  it("pays exactly once after crashing between the transaction and the ledger write", async () => {
    const folder = await mkdtemp(join(tmpdir(), "arrhessa-"));
    const file = join(folder, "ledger.json");
    const mock = await chain();
    const client = mock.as("relayer");
    const { call } = await start(client, fileLedger(file));
    await call(header(1n, PRICE));
    await call(header(2n, 2n * PRICE));

    // The transaction lands, then the process dies before hearing back.
    const dies: ContractClient = {
      ...client,
      execute: async (msg, funds) => {
        await client.execute(msg, funds);
        throw new Error("process killed");
      },
    };
    await createSettler({ client: dies, ledger: fileLedger(file) }).flush();
    expect(mock.balanceOf("summarise")).toBe(2n * PRICE);

    const restarted = fileLedger(file);
    expect(restarted.entries()[0]).toMatchObject({ seq: "2", settledSeq: "0" });
    await createSettler({ client, ledger: restarted }).flush();
    expect(restarted.entries()[0]).toMatchObject({ settledSeq: "2" });
    expect(mock.balanceOf("summarise")).toBe(2n * PRICE);
    await rm(folder, { recursive: true });
  });
});

it("does not serve the same IOU again after the client hangs up on the first request", async () => {
  const ledger = memoryLedger();
  const client = (await chain()).as("relayer");
  const paywall = arrhessa({ price: PRICE, payee: "summarise", client, chainId, contract, ledger });
  let started = 0;
  let firstStarted = () => {};
  const running = new Promise<void>((done) => (firstStarted = done));
  let closed = () => {};
  const hungUp = new Promise<void>((done) => (closed = done));
  const server = createServer((req, res) => {
    res.on("close", () => closed());
    // The handler is still working (a model call) when the client goes away.
    void paywall(req, res, () => {
      started++;
      if (started === 1) firstStarted();
      else res.end("done");
    });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  open.push(() => server.close());
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  const headers = { "x-iou": header(1n, PRICE) };

  const abort = new AbortController();
  const first = fetch(url, { headers, signal: abort.signal }).catch(() => {});
  await running;
  abort.abort();
  await first;
  await hungUp;
  const second = await fetch(url, { headers });
  expect(started).toBe(1);
  expect(second.status).toBe(402);
});
