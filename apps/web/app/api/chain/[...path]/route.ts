import { createProxy } from "../../../../lib/chain-proxy.ts";
import { REST_URL } from "../../../../lib/config.ts";

export const dynamic = "force-dynamic";

const proxy = createProxy({ rest: process.env.CHAIN_REST_URL || REST_URL });

export async function GET(request: Request, context: { params: Promise<{ path: string[] }> }) {
  const { path } = await context.params;
  const { status, body } = await proxy(path, new URL(request.url).searchParams);
  return Response.json(body, { status, headers: { "cache-control": "no-store" } });
}
