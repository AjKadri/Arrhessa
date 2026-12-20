import { resolve } from "node:path";
import { readMeId } from "@arrhessa/core";
import { DENOM, REST_URL } from "../../../lib/config.ts";
import { teamSender } from "../../../lib/sender.ts";
import { createLimiter, createTopup, DEFAULTS, type TopupResult } from "../../../lib/topup.ts";

let topup: ((address: string) => Promise<TopupResult>) | undefined;
// Each request can cost the testnet a lookup, so one caller does not get to ask without end.
const allow = createLimiter(10, 60_000);

function service() {
  const mnemonic = process.env.TOPUP_MNEMONIC;
  if (!mnemonic) return undefined;
  const rpc = process.env.RPC_URL || "https://beta-hub-26657.explorer-testnet.me";
  return (topup ??= createTopup({
    file: resolve(process.env.DATA_DIR || ".data", "topups.json"),
    amount: BigInt(process.env.TOPUP_AMOUNT || DEFAULTS.amount),
    dailyCap: BigInt(process.env.TOPUP_DAILY_CAP || DEFAULTS.dailyCap),
    meId: async (address) => (await readMeId(REST_URL, address))?.did ?? null,
    sender: teamSender(rpc, mnemonic, process.env.DENOM || DENOM),
  }));
}

export async function POST(request: Request) {
  const send = service();
  if (!send) return Response.json({ result: "not_configured" }, { status: 503 });
  // The reverse proxy in front adds the caller's address last.
  const caller = request.headers.get("x-forwarded-for")?.split(",").at(-1)?.trim() ?? "";
  if (!allow(caller)) return Response.json({ result: "busy" }, { status: 429 });
  const body = (await request.json().catch(() => null)) as { address?: unknown } | null;
  const address = typeof body?.address === "string" ? body.address.slice(0, 100) : "";
  return Response.json({ result: await send(address) });
}
