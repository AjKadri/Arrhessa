// The server side of the fallback: ME ID, balance and passport queries, and nothing else.
import { DEPLOYMENT } from "@arrhessa/chain";
import { isAddress } from "@arrhessa/core";

export interface ProxyAnswer {
  status: number;
  body: unknown;
}

export interface ProxyOptions {
  rest: string;
  contract?: string;
  fetch?: typeof fetch;
  now?: () => number;
}

const CACHE_MS = 5000;
const FIRST_WAIT_MS = 5000;
const LONGEST_WAIT_MS = 60_000;
/** Visitors cannot make this server hammer the chain, and get it blocked for everyone. */
const PER_SECOND = 5;
const MOST_CACHED = 1000;

const NUMBER = /^\d{1,20}$/;

/** The path to ask the chain for, or undefined if this is not one of the three queries. */
function upstreamPath(
  path: string[],
  params: URLSearchParams,
  contract: string,
): string | undefined {
  const at = path.join("/");
  if (at === "metaearth/did/did") {
    const address = params.get("address") ?? "";
    return isAddress(address) ? `/metaearth/did/did?address=${address}` : undefined;
  }
  const balance = /^cosmos\/bank\/v1beta1\/balances\/([^/]+)\/by_denom$/.exec(at);
  if (balance) {
    const ok = isAddress(balance[1]!) && params.get("denom") === DEPLOYMENT.denom;
    return ok ? `/${at}?denom=${DEPLOYMENT.denom}` : undefined;
  }
  const query = contractQuery(at, params);
  if (!query) return undefined;
  const encoded = btoa(JSON.stringify(query)).replaceAll("+", "-").replaceAll("/", "_");
  return `/cosmwasm/wasm/v1/contract/${contract}/smart/${encodeURIComponent(encoded)}`;
}

function contractQuery(at: string, params: URLSearchParams): object | undefined {
  const id = params.get("id") ?? "";
  const did = params.get("did") ?? "";
  const payee = params.get("payee") ?? "";
  if (at === "passport" && NUMBER.test(id)) return { passport: { passport_id: id } };
  if (at === "passport" && NUMBER.test(did)) return { passport_by_did: { did } };
  if (at === "verify" && NUMBER.test(id) && isAddress(payee)) {
    return { verify: { passport_id: id, payee } };
  }
  return undefined;
}

/** A "no" the chain itself gave, which is an answer and not a failure. */
const saidNo = (body: unknown): boolean =>
  /DID not found|query wasm contract failed/.test((body as { message?: string })?.message ?? "");

export function createProxy({
  rest,
  contract = DEPLOYMENT.contract,
  fetch: send = fetch,
  now = Date.now,
}: ProxyOptions) {
  const cache = new Map<string, { at: number; answer: ProxyAnswer }>();
  const asking = new Map<string, Promise<ProxyAnswer>>();
  let recent: number[] = [];
  let failures = 0;
  let blockedUntil = 0;
  const busy = (error: string): ProxyAnswer => ({ status: 503, body: { error } });

  async function ask(path: string): Promise<ProxyAnswer> {
    try {
      const response = await send(`${rest}${path}`, { signal: AbortSignal.timeout(10_000) });
      const body: unknown = await response.json().catch(() => undefined);
      // A request the chain calls bad is an answer too, or one visitor could silence the proxy.
      const answered = response.ok || [400, 404].includes(response.status) || saidNo(body);
      if (body !== undefined && answered) {
        failures = 0;
        const answer = { status: response.status, body };
        // Contract answers are never reused: the agent reads what is settled and then what is
        // left, and an older "left" beside a newer "settled" would have it sign past the vault.
        if (!path.startsWith("/cosmwasm/")) {
          if (cache.size >= MOST_CACHED) cache.clear();
          cache.set(path, { at: now(), answer });
        }
        return answer;
      }
      throw new Error(`the chain answered ${response.status}`);
    } catch (error) {
      if (now() >= blockedUntil) {
        blockedUntil = now() + Math.min(LONGEST_WAIT_MS, FIRST_WAIT_MS * 2 ** failures++);
      }
      console.warn(`chain proxy: ${(error as Error).message}`);
      return busy("the chain is not answering");
    }
  }

  return async function handle(path: string[], params: URLSearchParams): Promise<ProxyAnswer> {
    const target = upstreamPath(path, params, contract);
    if (!target) return { status: 404, body: { error: "not found" } };
    const hit = cache.get(target);
    if (hit && now() - hit.at < CACHE_MS) return hit.answer;
    const pending = asking.get(target);
    if (pending) return pending;
    if (now() < blockedUntil) return busy("waiting before asking the chain again");
    recent = recent.filter((at) => now() - at < 1000);
    if (recent.length >= PER_SECOND) return busy("too many reads at once");
    recent.push(now());
    const request = ask(target).finally(() => asking.delete(target));
    asking.set(target, request);
    return request;
  };
}
