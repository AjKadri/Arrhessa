import { mkdtemp, rm } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { addressOf, httpActivitySource, httpContractClient, publicKeyOf } from "@arrhessa/core";
import type { Activity, ActivitySource } from "@arrhessa/core";
import { createMockServer } from "@arrhessa/mock-server";
import { describe, expect, it } from "vitest";
import { createIndexer } from "../src/indexer.ts";

const call = (id: number, passportId = "1"): Activity => ({
  id,
  time: id * 1000,
  passportId,
  type: "call",
  attributes: {},
});

function fake(log: string, records: Activity[]) {
  const state = { log, records, down: false };
  const source: ActivitySource = {
    async read(after) {
      if (state.down) throw new Error("down");
      return { log: state.log, records: state.records.filter((r) => r.id > after) };
    },
  };
  return { state, source };
}

describe("indexer", () => {
  it("keeps each record once and picks up new ones after a restart", async () => {
    const folder = await mkdtemp(join(tmpdir(), "arrhessa-"));
    const { state, source } = fake("a", [call(1), call(2, "2")]);
    const options = { file: join(folder, "db"), sources: { api: source }, simulated: true };
    let indexer = createIndexer(options);
    await indexer.poll();
    await indexer.poll();
    indexer.close();
    state.records.push(call(3));
    indexer = createIndexer(options);
    await indexer.poll();
    expect(indexer.feed().events.map((e) => e.time)).toEqual([3000, 2000, 1000]);
    expect(indexer.feed("2").events).toHaveLength(1);
    expect(indexer.feed("2").events[0]).toMatchObject({ source: "api", simulated: true });
    indexer.close();
    await rm(folder, { recursive: true });
  });

  it("tells each event who owns its passport once the creation is indexed", async () => {
    const created: Activity = {
      id: 1,
      time: 1000,
      passportId: "5",
      type: "created",
      attributes: { owner_did: "2612000000009" },
    };
    const { source } = fake("a", [created, call(2, "5"), call(3, "6")]);
    const indexer = createIndexer({
      file: ":memory:",
      sources: { chain: source },
      simulated: false,
    });
    await indexer.poll();
    const owners = Object.fromEntries(
      indexer.feed().events.map((e) => [e.passportId + e.type, e.ownerDid]),
    );
    expect(owners).toEqual({
      "5created": "2612000000009",
      "5call": "2612000000009",
      "6call": undefined,
    });
    indexer.close();
  });

  it("lists the strikes on one ME ID, whichever passport they came from", async () => {
    const strike = (id: number, passportId: string, did: string): Activity => ({
      id,
      time: id,
      passportId,
      type: "strike",
      attributes: { owner_did: did },
    });
    const many = Array.from({ length: 300 }, (_, i) => call(i + 10, "5"));
    const records = [strike(1, "8", "a"), strike(2, "9", "b"), strike(3, "12", "a"), ...many];
    const { source } = fake("a", records);
    const indexer = createIndexer({
      file: ":memory:",
      sources: { chain: source },
      simulated: false,
    });
    await indexer.poll();
    await new Promise<void>((done) => indexer.server.listen(0, done));
    const { port } = indexer.server.address() as AddressInfo;
    const response = await fetch(`http://127.0.0.1:${port}/strikes?did=a`);
    const body = (await response.json()) as { events: { passportId: string }[] };
    expect(body.events.map((e) => e.passportId)).toEqual(["8", "12"]);
    indexer.server.close();
    indexer.close();
  });

  it("counts what it has indexed", async () => {
    const at = (id: number, type: string): Activity => ({
      id,
      time: id,
      passportId: "1",
      type,
      attributes: {},
    });
    const { source } = fake("a", [
      at(1, "created"),
      at(2, "call"),
      at(3, "call"),
      at(4, "settled"),
      at(5, "strike"),
      at(6, "slashed"),
    ]);
    const indexer = createIndexer({
      file: ":memory:",
      sources: { chain: source },
      simulated: false,
    });
    await indexer.poll();
    expect(indexer.stats()).toEqual({ passports: 1, calls: 2, settled: 1, strikes: 1, slashed: 1 });
    indexer.close();
  });

  it("starts over when the log does, and says when a source is down", async () => {
    const { state, source } = fake("a", [call(1), call(2)]);
    const indexer = createIndexer({ file: ":memory:", sources: { api: source }, simulated: true });
    await indexer.poll();
    Object.assign(state, { log: "b", records: [call(1, "9")] });
    await indexer.poll();
    expect(indexer.feed().events.map((e) => e.passportId)).toEqual(["9"]);
    state.down = true;
    await indexer.poll();
    expect(indexer.feed()).toMatchObject({ unreachable: ["api"], events: [{ passportId: "9" }] });
    indexer.close();
  });

  it("follows the mock server", async () => {
    const folder = await mkdtemp(join(tmpdir(), "arrhessa-"));
    const owner = new Uint8Array(32).fill(0x22);
    const server = createMockServer({
      file: join(folder, "state.json"),
      chainId: "mechain_400-1",
      contract: "me1simulatedcontract",
      identity: async (a) =>
        a === addressOf(publicKeyOf(owner)) ? { did: "123", kycLevel: "KYC_LEVEL_ONE" } : null,
      grant: 1000n,
    });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const client = httpContractClient({ url, privateKey: owner });
    await client.execute(
      {
        create_passport: {
          agent_pubkey: Buffer.from(publicKeyOf(new Uint8Array(32).fill(3))).toString("base64"),
          budget: "600",
          bond: "400",
          per_call_cap: "10",
          daily_cap: "100",
          allowed: [],
        },
      },
      1000n,
    );
    await client.execute({ revoke: { passport_id: "1" } });
    await client.execute({ revoke: { passport_id: "1" } });
    const indexer = createIndexer({
      file: ":memory:",
      sources: { contract: httpActivitySource(`${url}/events`) },
      simulated: true,
    });
    await indexer.poll();
    expect(indexer.feed("1").events.map((e) => e.type)).toEqual(["revoked", "created"]);
    indexer.close();
    server.closeAllConnections();
    server.close();
    await rm(folder, { recursive: true });
  });
});
