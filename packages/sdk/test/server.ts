// A local paid API that checks IOUs the way the middleware will have to.
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { secp256k1 } from "@noble/curves/secp256k1.js";
import { decodeIouHeader, verify, type IouHeader } from "@arrhessa/core";

// TEST KEY ONLY.
export const agentKey = new Uint8Array(32).fill(0x11);
const pubkey = Buffer.from(secp256k1.getPublicKey(agentKey, true)).toString("hex");

export const passport = {
  id: 1n,
  chainId: "mechain_400-1",
  contract: "me1testcontract",
  perCallCap: 1_000_000n,
  payees: ["summarise", "translate"],
  limits: async () => ({
    budgetRemaining: 100_000_000n,
    dailyCap: 100_000_000n,
    spentToday: 0n,
    settled: {},
  }),
};
export const PRICE = 1_000_000n;

export async function startServer(price = PRICE) {
  const received: IouHeader[] = [];
  const accepted = new Map<string, IouHeader>();
  const server = {
    url: "",
    received,
    accepted,
    /** Set to answer the next payments with 402 and this reason. */
    reject: undefined as string | undefined,
    onPayment: undefined as (() => boolean) | undefined,
    close: () => {
      http.closeAllConnections();
      http.close();
    },
  };

  const http = createServer((request, response) => {
    const payee = request.url!.slice(1);
    const challenge = {
      scheme: "arrhessa-iou-v1",
      price: price.toString(),
      payee,
      passport_required: true,
      chain_id: passport.chainId,
      contract: passport.contract,
    };
    const refuse = (reason?: string) => {
      response.writeHead(402, { "content-type": "application/json" });
      response.end(JSON.stringify({ ...challenge, reason }));
    };
    const header = request.headers["x-iou"];
    if (typeof header !== "string") return refuse();

    const iou = decodeIouHeader(header);
    received.push(iou);
    // Returning true swallows the request: no response is ever sent.
    if (server.onPayment?.()) return;
    if (server.reject) return refuse(server.reject);

    if (iou.chainId !== passport.chainId || iou.contract !== passport.contract) {
      return refuse("wrong_chain");
    }
    const fields = {
      chainId: passport.chainId,
      contract: passport.contract,
      passportId: iou.passportId,
      payee: iou.payee,
      cumulativeAmount: iou.cumulativeAmount,
      seq: iou.seq,
    };
    if (
      Buffer.from(iou.pubkey).toString("hex") !== pubkey ||
      !verify(fields, iou.signature, iou.pubkey)
    ) {
      return refuse("bad_signature");
    }
    const last = accepted.get(payee);
    if (iou.seq <= (last?.seq ?? 0n)) return refuse("stale_seq");
    if (iou.cumulativeAmount < (last?.cumulativeAmount ?? 0n) + price) return refuse("over_cap");
    accepted.set(payee, iou);
    response.writeHead(200, { "x-iou-accepted": iou.seq.toString() });
    response.end("ok");
  });
  await new Promise<void>((done) => http.listen(0, "127.0.0.1", done));
  server.url = `http://127.0.0.1:${(http.address() as AddressInfo).port}`;
  return server;
}
