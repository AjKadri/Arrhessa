import { resolve } from "node:path";
import { readMeId } from "@arrhessa/core";
import { DENOM, REST_URL } from "../../../lib/config.ts";
import { teamSender } from "../../../lib/sender.ts";
import { createTopup, type TopupResult } from "../../../lib/topup.ts";

let topup: ((address: string) => Promise<TopupResult>) | undefined;

function service() {
  const mnemonic = process.env.TOPUP_MNEMONIC;
  if (!mnemonic) return undefined;
  const rpc = process.env.RPC_URL ?? "https://beta-hub-26657.explorer-testnet.me";
  return (topup ??= createTopup({
    file: resolve(process.env.DATA_DIR ?? ".data", "topups.json"),
    amount: BigInt(process.env.TOPUP_AMOUNT ?? "10000000"),
    dailyCap: BigInt(process.env.TOPUP_DAILY_CAP ?? "200000000"),
    hasMeId: async (address) => (await readMeId(REST_URL, address)) !== null,
    sender: teamSender(rpc, mnemonic, process.env.DENOM ?? DENOM),
  }));
}

export async function POST(request: Request) {
  const send = service();
  if (!send) return Response.json({ result: "not_configured" }, { status: 503 });
  const body = (await request.json().catch(() => null)) as { address?: unknown } | null;
  const address = typeof body?.address === "string" ? body.address.slice(0, 100) : "";
  return Response.json({ result: await send(address) });
}
