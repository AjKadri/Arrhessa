import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { secp256k1 } from "@noble/curves/secp256k1.js";
import { encodeIouHeader, sign, type ContractClient } from "@arrhessa/core";
import { MockContract } from "@arrhessa/mock";
import { arrhessa, createSettler, memoryLedger, type Ledger } from "../src/index.ts";

// TEST KEY ONLY.
export const agentKey = new Uint8Array(32).fill(0x11);
export const agentPubkey = Buffer.from(secp256k1.getPublicKey(agentKey, true)).toString("base64");
export const chainId = "mechain_400-1";
export const contract = "me1mockcontract";
export const PRICE = 1_000_000n;

/** A mock chain with one passport: 1 MEC budget, 2 MEC bond, two allowed APIs. */
export async function chain(allowance = "25000000") {
  const mock = new MockContract({ chainId, contract, startTime: 1_800_000_000 });
  mock.register("ada", { did: "2612110000001", kycLevel: "1" });
  mock.fund("ada", 300_000_000n);
  await mock.as("ada").execute(
    {
      create_passport: {
        agent_pubkey: agentPubkey,
        budget: "100000000",
        bond: "200000000",
        per_call_cap: "1000000",
        daily_cap: "100000000",
        allowed: [
          { payee: "summarise", allowance },
          { payee: "translate", allowance },
        ],
      },
    },
    300_000_000n,
  );
  return mock;
}

export function header(seq: bigint, cumulative: bigint, change: Record<string, unknown> = {}) {
  const fields = {
    chainId,
    contract,
    passportId: 1n,
    payee: "summarise",
    cumulativeAmount: cumulative,
    seq,
    ...change,
  };
  return encodeIouHeader({ ...fields, ...sign(fields, agentKey) });
}

export async function api(
  client: ContractClient,
  ledger: Ledger = memoryLedger(),
  everyCalls = 20,
) {
  const clock = { time: 0, status: 200 };
  const settler = createSettler({ client, ledger, everyCalls, now: () => clock.time });
  const paywall = arrhessa({
    price: PRICE,
    payee: "summarise",
    client,
    chainId,
    contract,
    ledger,
    settler,
    now: () => clock.time,
  });
  const server: Server = createServer((req, res) => {
    void paywall(req, res, () => {
      res.writeHead(clock.status);
      res.end("done");
    });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  const call = async (value: string) => {
    const response = await fetch(url, { headers: { "x-iou": value } });
    const text = await response.text();
    const reason = response.status === 402 ? (JSON.parse(text).reason as string) : undefined;
    return { status: response.status, reason, headers: response.headers };
  };
  return { call, url, settler, ledger, clock, close: () => server.close() };
}
