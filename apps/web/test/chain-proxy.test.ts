import { DEPLOYMENT } from "@arrhessa/chain";
import { describe, expect, it, vi } from "vitest";
import { createProxy } from "../lib/chain-proxy.ts";

const address = "me1x6ycgn0wmhtxgw0p8vercu8uzsuqnrryt8lwnp";
/** Looks like an address, with a checksum that is wrong. */
const mistyped = `me1${"q".repeat(38)}`;
const q = (params: Record<string, string> = {}) => new URLSearchParams(params);

function proxy(answer: () => Response = () => Response.json({ data: { ok: 1 } })) {
  let now = 0;
  const upstream = vi.fn<(url: string) => Promise<Response>>(async () => answer());
  const p = createProxy({ rest: "https://up", fetch: upstream as never, now: () => now });
  return { p, upstream, at: (t: number) => (now = t) };
}
const balance = ["cosmos", "bank", "v1beta1", "balances", address, "by_denom"] as const;

describe("chain proxy", () => {
  it("forwards only ME ID, balance and passport queries", async () => {
    const { p, upstream } = proxy();
    await p(["metaearth", "did", "did"], q({ address }));
    await p([...balance], q({ denom: "umec" }));
    await p(["passport"], q({ id: "5" }));
    expect(upstream.mock.calls.map((c) => c[0])).toEqual([
      `https://up/metaearth/did/did?address=${address}`,
      `https://up/cosmos/bank/v1beta1/balances/${address}/by_denom?denom=umec`,
      `https://up/cosmwasm/wasm/v1/contract/${DEPLOYMENT.contract}/smart/${encodeURIComponent(
        btoa('{"passport":{"passport_id":"5"}}'),
      )}`,
    ]);
  });

  it("refuses everything else without calling the chain", async () => {
    const { p, upstream } = proxy();
    for (const [path, params] of [
      [["cosmos", "tx", "v1beta1", "txs"], q()],
      [["metaearth", "did", "did"], q({ address: "me1x&height=1" })],
      [["passport"], q({ id: "5;drop" })],
      [[...balance], q({ denom: "uatom" })],
    ] as const) {
      expect((await p([...path], params)).status).toBe(404);
    }
    expect(upstream).not.toHaveBeenCalled();
  });

  it("answers balances from a 5 second cache, and asks once for simultaneous requests", async () => {
    const { p, upstream, at } = proxy();
    const ask = () => p([...balance], q({ denom: "umec" }));
    await Promise.all([ask(), ask()]);
    at(4_999);
    await ask();
    expect(upstream).toHaveBeenCalledTimes(1);
    at(5_000);
    await ask();
    expect(upstream).toHaveBeenCalledTimes(2);
  });

  // The agent reads what is settled first and then what is left. A cached vault from before a
  // settlement, next to a settled amount from after it, would have it sign past the vault.
  it("never answers a contract query from the cache", async () => {
    const { p, upstream } = proxy();
    await p(["passport"], q({ id: "5" }));
    await p(["passport"], q({ id: "5" }));
    await p(["verify"], q({ id: "5", payee: address }));
    await p(["verify"], q({ id: "5", payee: address }));
    expect(upstream).toHaveBeenCalledTimes(4);
  });

  it("refuses an address with a bad checksum without asking the chain", async () => {
    const { p, upstream } = proxy();
    expect((await p(["metaearth", "did", "did"], q({ address: mistyped }))).status).toBe(404);
    expect(upstream).not.toHaveBeenCalled();
  });

  it("does not take a bad request for an outage", async () => {
    const { p, upstream } = proxy(() => Response.json({ message: "invalid" }, { status: 400 }));
    expect((await p(["passport"], q({ id: "1" }))).status).toBe(400);
    expect((await p(["passport"], q({ id: "2" }))).status).toBe(400);
    expect(upstream).toHaveBeenCalledTimes(2);
  });

  it("passes on the chain's own no, such as a missing ME ID", async () => {
    const { p } = proxy(() => Response.json({ message: "DID not found" }, { status: 500 }));
    expect(await p(["metaearth", "did", "did"], q({ address }))).toEqual({
      status: 500,
      body: { message: "DID not found" },
    });
  });

  it("stops calling a chain that answers 403, and waits longer each time", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const { p, upstream, at } = proxy(() => new Response("no", { status: 403 }));
    const ask = (id: string) => p(["passport"], q({ id }));
    expect((await ask("1")).status).toBe(503);
    expect((await ask("2")).status).toBe(503);
    expect(upstream).toHaveBeenCalledTimes(1);
    at(5_000);
    await ask("1");
    expect(upstream).toHaveBeenCalledTimes(2);
    at(10_000); // 5 s after the second refusal: the wait is now 10 s
    await ask("1");
    expect(upstream).toHaveBeenCalledTimes(2);
    vi.restoreAllMocks();
  });

  it("never sends the chain more than five requests in a second", async () => {
    const { p, upstream } = proxy();
    const results = [];
    for (let id = 1; id <= 8; id++) results.push(await p(["passport"], q({ id: String(id) })));
    expect(upstream).toHaveBeenCalledTimes(5);
    expect(results.at(-1)!.status).toBe(503);
  });
});
