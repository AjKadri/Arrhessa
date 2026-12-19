import { ChainUnreachable, readBalance } from "@arrhessa/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createReader } from "../lib/chain-read.ts";
import { heroFocus } from "../lib/hero.ts";

afterEach(() => vi.restoreAllMocks());

const down = () => Promise.reject(new ChainUnreachable("403"));
const quiet = () => vi.spyOn(console, "warn").mockImplementation(() => {});

describe("createReader", () => {
  it("reads directly while that works", async () => {
    const reader = createReader();
    const proxy = vi.fn(async () => "proxied");
    expect(await reader.read(async () => "direct", proxy)).toBe("direct");
    expect(proxy).not.toHaveBeenCalled();
    expect(reader.route()).toBe("direct");
  });

  it("falls back to the proxy when the direct read is blocked, and logs why", async () => {
    const warn = quiet();
    // A load balancer's 403: no JSON and nothing the chain would say.
    vi.stubGlobal("fetch", async (url: string) =>
      url.startsWith("https://chain")
        ? new Response("<html>403 Forbidden</html>", { status: 403 })
        : Response.json({ balance: { amount: "25000000" } }),
    );
    const reader = createReader();
    const balance = await reader.read(
      () => readBalance("https://chain", "me1a", "umec"),
      () => readBalance("/api/chain", "me1a", "umec"),
    );
    expect(balance).toBe(25_000_000n);
    expect(reader.route()).toBe("proxy");
    expect(warn.mock.calls[0]![1]).toBeInstanceOf(ChainUnreachable);
    vi.unstubAllGlobals();
  });

  it("leaves the blocked route alone for a while, longer each time", async () => {
    quiet();
    let now = 0;
    const reader = createReader({ now: () => now });
    const direct = vi.fn(down);
    const read = () => reader.read(direct, async () => "p");
    await read();
    await read();
    expect(direct).toHaveBeenCalledTimes(1);
    now = 30_000;
    await read();
    expect(direct).toHaveBeenCalledTimes(2);
    now = 60_000; // only 30 s after the second failure: the wait is now 60 s
    await read();
    expect(direct).toHaveBeenCalledTimes(2);
  });

  it("says both are down, and recovers", async () => {
    quiet();
    const reader = createReader();
    const seen: string[] = [];
    reader.subscribe(() => seen.push(reader.route()));
    await expect(reader.read(down, down)).rejects.toBeInstanceOf(ChainUnreachable);
    expect(reader.route()).toBe("down");
    expect(await reader.read(down, async () => 1)).toBe(1);
    expect(seen).toEqual(["down", "proxy"]);
  });

  it("does not take a slow network for an answer", async () => {
    quiet();
    const reader = createReader({ directMs: 20 });
    const hang = () => new Promise<string>(() => {});
    expect(await reader.read(hang, async () => "p")).toBe("p");
  });

  it("passes the contract's own no straight through", async () => {
    const reader = createReader();
    const proxy = vi.fn(async () => "p");
    const no = () => Promise.reject(new Error("passport 9 not found"));
    await expect(reader.read(no, proxy)).rejects.toThrow("not found");
    expect(proxy).not.toHaveBeenCalled();
  });
});

describe("heroFocus", () => {
  const events = [
    { type: "call", passportId: "12", ownerDid: "2" },
    { type: "call", passportId: "5", ownerDid: "1" },
  ];
  it("waits for the feed before choosing", () => {
    expect(heroFocus(undefined, "1", false)).toBeUndefined();
  });
  it("takes the demo agent's passport, else the latest live one", () => {
    expect(heroFocus(events, "1", false)).toBe("5");
    expect(heroFocus(events, "", false)).toBe("12");
  });
  it("shows passport 5 when the feed has nothing or cannot be read", () => {
    expect(heroFocus([], "1", false)).toBe("5");
    expect(heroFocus(undefined, "1", true)).toBe("5");
  });
});
