import { mkdtemp, rm, writeFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  addressOf,
  ChainUnreachable,
  httpContractClient,
  publicKeyOf,
  signRequest,
  type ExecuteMsg,
} from "@arrhessa/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createMockServer, type MockServerOptions } from "../src/server.ts";

// TEST KEYS ONLY.
const owner = new Uint8Array(32).fill(0x11);
const stranger = new Uint8Array(32).fill(0x22);
const address = addressOf(publicKeyOf(owner));

const create: ExecuteMsg = {
  create_passport: {
    agent_pubkey: Buffer.from(publicKeyOf(new Uint8Array(32).fill(0x33))).toString("base64"),
    budget: "100000000",
    bond: "200000000",
    per_call_cap: "1000000",
    daily_cap: "100000000",
    allowed: [{ payee: "api", allowance: "5000000" }],
  },
};

let folder: string;
let url: string;
let close: () => void;
let lookup: MockServerOptions["identity"];

async function start() {
  const server = createMockServer({
    file: join(folder, "state.json"),
    chainId: "mechain_400-1",
    contract: "me1simulatedcontract",
    identity: (a) => lookup(a),
    grant: 1_000_000_000n,
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  close = () => {
    server.closeAllConnections();
    server.close();
  };
}

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "arrhessa-"));
  lookup = async (a) => (a === address ? { did: "123", kycLevel: "KYC_LEVEL_ONE" } : null);
  await start();
});
afterEach(async () => {
  close();
  await rm(folder, { recursive: true, force: true });
});

const as = (privateKey?: Uint8Array) =>
  httpContractClient({ url, ...(privateKey && { privateKey }) });
const post = (body: unknown) =>
  fetch(`${url}/execute`, { method: "POST", body: JSON.stringify(body) });

describe("mock server", () => {
  it("keeps passports across a restart", async () => {
    await as(owner).execute(create, 300_000_000n);
    close();
    await start();
    const { passports } = await as().passportByDid("123");
    expect(passports).toMatchObject([{ owner: address, budget_remaining: "100000000" }]);
    await as(owner).execute({ revoke: { passport_id: "1" } });
    expect((await as().passport("1")).status).toBe("revoked");
  });

  it("lets only the owner's key change a passport", async () => {
    await as(owner).execute(create, 300_000_000n);
    const revoke: ExecuteMsg = { revoke: { passport_id: "1" } };
    await expect(as().execute(revoke)).rejects.toThrow("signature");
    await expect(as(stranger).execute(revoke)).rejects.toThrow("owner");

    const chain = { chain_id: "mechain_400-1", contract: "me1simulatedcontract" };
    const request = signRequest(chain, { sender: address, msg: revoke, funds: "0" }, stranger, 1);
    expect((await post(request)).status).toBe(401);
  });

  it("applies a repeated request once", async () => {
    const chain = { chain_id: "mechain_400-1", contract: "me1simulatedcontract" };
    const request = signRequest(
      chain,
      { sender: address, msg: create, funds: "300000000" },
      owner,
      5,
    );
    const [first, second] = await Promise.all([post(request), post(request)]);
    expect([first.status, second.status].sort()).toEqual([200, 401]);
    expect((await as().passportByDid("123")).passports).toHaveLength(1);
  });

  it("creates nothing without an ME ID", async () => {
    await expect(as(stranger).execute(create, 300_000_000n)).rejects.toThrow("no active ME ID");
  });

  it("says the chain is unreachable instead of guessing", async () => {
    lookup = () => Promise.reject(new Error("ECONNREFUSED"));
    await expect(as(owner).execute(create, 300_000_000n)).rejects.toThrow(ChainUnreachable);
  });

  it("refuses to start over a damaged state file", async () => {
    close();
    await writeFile(join(folder, "state.json"), "{half");
    await expect(start()).rejects.toThrow();
  });
});
