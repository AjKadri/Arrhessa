import { describe, expect, it } from "vitest";
import { activityOf, chainError, feeFor, type RpcTx } from "../src/index.ts";

const attrs = (o: Record<string, string>) =>
  Object.entries({ _contract_address: "me1c", ...o }).map(([key, value]) => ({ key, value }));

const tx: RpcTx = {
  hash: "AB",
  height: "10",
  index: 2,
  tx_result: {
    events: [
      { type: "transfer", attributes: [] },
      { type: "wasm", attributes: attrs({ action: "create_passport", passport_id: "3" }) },
      { type: "wasm", attributes: attrs({ action: "settle", passport_id: "3" }) },
      { type: "wasm-settled", attributes: attrs({ passport_id: "3", paid: "5" }) },
      {
        type: "wasm-settled",
        attributes: attrs({ _contract_address: "me1other", passport_id: "9" }),
      },
    ],
  },
};

describe("chain", () => {
  it("reads this contract's events, and creation from the wasm action", () => {
    expect(activityOf(tx, "me1c")).toMatchObject([
      { id: 1_000_201, passportId: "3", type: "created", txHash: "AB" },
      { id: 1_000_203, passportId: "3", type: "settled", attributes: { paid: "5" } },
    ]);
  });

  it("uses the contract's own creation and revoke events, and not the action as well", () => {
    const both: RpcTx = {
      ...tx,
      tx_result: {
        events: [
          { type: "wasm", attributes: attrs({ action: "create_passport", passport_id: "4" }) },
          {
            type: "wasm-passport_created",
            attributes: attrs({ passport_id: "4", owner: "me1a", budget: "5", bond: "4" }),
          },
          { type: "wasm", attributes: attrs({ action: "revoke", passport_id: "4" }) },
          {
            type: "wasm-revoked",
            attributes: attrs({ passport_id: "4", withdraw_after: "99" }),
          },
        ],
      },
    };
    const found = activityOf(both, "me1c");
    expect(found.map((r) => [r.type, r.passportId])).toEqual([
      ["created", "4"],
      ["revoked", "4"],
    ]);
    expect(found[0]!.attributes).toMatchObject({ budget: "5", bond: "4" });
  });

  it("still reads creation of another passport from its action in the same transaction", () => {
    const mixed: RpcTx = {
      ...tx,
      tx_result: {
        events: [
          { type: "wasm", attributes: attrs({ action: "create_passport", passport_id: "5" }) },
          { type: "wasm-passport_created", attributes: attrs({ passport_id: "6" }) },
        ],
      },
    };
    expect(activityOf(mixed, "me1c").map((r) => [r.type, r.passportId])).toEqual([
      ["created", "5"],
      ["created", "6"],
    ]);
  });

  it("never pays less than the chain's minimum", () => {
    expect(feeFor(1).amount[0]!.amount).toBe("10000");
    expect(feeFor(200_000).amount[0]!.amount).toBe("28000");
  });

  it("tells an unreachable chain from a refusal", () => {
    expect(chainError(new Error("fetch failed")).name).toBe("ChainUnreachable");
    expect(chainError(new Error("only the owner may do this")).name).toBe("Error");
  });
});
