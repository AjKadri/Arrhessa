import { ChainUnreachable } from "@arrhessa/core";
import { describe, expect, it } from "vitest";
import { chainError } from "../src/client.ts";

describe("chainError", () => {
  it("reads a load balancer's refusal as unreachable, not as the contract saying no", () => {
    for (const status of [403, 429, 502]) {
      const e = new Error(`Bad status on response: ${status}`);
      expect(chainError(e)).toBeInstanceOf(ChainUnreachable);
    }
    const no = new Error("Query failed with (6): passport 9 not found: query wasm contract failed");
    expect(chainError(no)).toBe(no);
  });
});
