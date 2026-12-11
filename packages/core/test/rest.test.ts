import { afterEach, describe, expect, it, vi } from "vitest";
import { ChainUnreachable, formatMec, parseMec, readBalance, readMeId } from "../src/index.ts";

const reply = (status: number, body: unknown) =>
  vi.stubGlobal("fetch", async () => Response.json(body, { status }));
afterEach(() => vi.unstubAllGlobals());

describe("readMeId", () => {
  // The shape returned by the testnet on 2026-12-11.
  const info = { did: "123", status: "DID_STATUS_ACTIVE", kycLevel: "KYC_LEVEL_TWO" };

  it("returns an active ID", async () => {
    reply(200, { info });
    expect(await readMeId("r", "a")).toEqual({ did: "123", kycLevel: "KYC_LEVEL_TWO" });
  });

  it("treats a missing or inactive ID as none", async () => {
    reply(500, { code: 2, message: "codespace did code 111: DID not found" });
    expect(await readMeId("r", "a")).toBeNull();
    reply(200, { info: { ...info, status: "DID_STATUS_FROZEN" } });
    expect(await readMeId("r", "a")).toBeNull();
  });

  it("does not mistake an outage for no ID", async () => {
    reply(500, { message: "internal error" });
    await expect(readMeId("r", "a")).rejects.toThrow(ChainUnreachable);
    vi.stubGlobal("fetch", () => Promise.reject(new Error("offline")));
    await expect(readBalance("r", "a", "umec")).rejects.toThrow(ChainUnreachable);
  });
});

describe("MEC amounts", () => {
  it.each([
    ["0.01", 1_000_000n],
    ["2", 200_000_000n],
    ["0.00000001", 1n],
  ])("%s", (text, value) => {
    expect(parseMec(text)).toBe(value);
    expect(formatMec(value)).toBe(text);
  });

  it.each(["", "-1", "1e3", "0.000000001", "1,5"])("rejects %j", (text) => {
    expect(() => parseMec(text)).toThrow();
  });
});
