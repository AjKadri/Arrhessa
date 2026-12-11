// Reads from the real chain's REST API. Works in the browser and on a server.
import { ChainUnreachable } from "./http-client.ts";

export interface MeId {
  did: string;
  kycLevel: string;
}

async function get(url: string): Promise<{ ok: boolean; status: number; body: unknown }> {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(10_000) });
    return { ok: response.ok, status: response.status, body: await response.json() };
  } catch {
    throw new ChainUnreachable("chain unreachable");
  }
}

/** The ME ID of an address, or null if it has no active one. */
export async function readMeId(rest: string, address: string): Promise<MeId | null> {
  const { ok, status, body } = await get(
    `${rest}/metaearth/did/did?address=${encodeURIComponent(address)}`,
  );
  const { info, message } = body as {
    info?: { did: string; status: string; kycLevel: string };
    message?: string;
  };
  if (ok && info) {
    return info.status === "DID_STATUS_ACTIVE" ? { did: info.did, kycLevel: info.kycLevel } : null;
  }
  // The chain reports a missing ID as a server error.
  if (message?.includes("DID not found")) return null;
  throw new ChainUnreachable(`ME ID lookup failed (${status})`);
}

export async function readBalance(rest: string, address: string, denom: string): Promise<bigint> {
  const { ok, status, body } = await get(
    `${rest}/cosmos/bank/v1beta1/balances/${encodeURIComponent(address)}/by_denom?denom=${denom}`,
  );
  const amount = (body as { balance?: { amount?: string } }).balance?.amount;
  if (!ok || amount === undefined) throw new ChainUnreachable(`balance lookup failed (${status})`);
  return BigInt(amount);
}
