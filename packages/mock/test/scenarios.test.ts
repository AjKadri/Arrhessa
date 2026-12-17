// Runs spec/scenarios.json. The contract's own tests must reach the same outcomes.
import { readFileSync } from "node:fs";
import { secp256k1 } from "@noble/curves/secp256k1.js";
import { sign, type ContractEvent, type ExecuteMsg, type SignedIou } from "@arrhessa/core";
import { describe, expect, it } from "vitest";
import { MockContract } from "../src/index.ts";

type Unsigned = Omit<SignedIou, "signature">;
interface Step {
  advance_seconds?: number;
  execute?: { sender: string; funds?: string; msg: ExecuteMsg };
  expect_events?: ContractEvent[];
  expect_error?: boolean;
}
interface Scenario {
  name: string;
  initial_wallets: Record<string, string>;
  steps: Step[];
  expect_final: {
    passport: Record<string, string | number>;
    wallets: Record<string, string>;
    contract_balance: string;
  };
}

const file = JSON.parse(
  readFileSync(new URL("../../../spec/scenarios.json", import.meta.url), "utf8"),
) as {
  config: { chain_id: string; owner_did: string; owner_kyc_level: string };
  test_agent_private_key_hex: string;
  scenarios: Scenario[];
};
const key = new Uint8Array(Buffer.from(file.test_agent_private_key_hex, "hex"));
const pubkey = Buffer.from(secp256k1.getPublicKey(key, true)).toString("base64");
const chainId = file.config.chain_id;
const contract = "me1mockcontract";

function signIou(iou: Unsigned): SignedIou {
  const { signature } = sign(
    {
      chainId,
      contract,
      passportId: BigInt(iou.passport_id),
      payee: iou.payee,
      cumulativeAmount: BigInt(iou.cumulative_amount),
      seq: BigInt(iou.seq),
    },
    key,
  );
  return { ...iou, signature: Buffer.from(signature).toString("base64") };
}

function prepare(msg: ExecuteMsg): ExecuteMsg {
  if ("create_passport" in msg) {
    return { create_passport: { ...msg.create_passport, agent_pubkey: pubkey } };
  }
  if ("settle" in msg) return { settle: { iou: signIou(msg.settle.iou) } };
  if ("report_equivocation" in msg) {
    const { first, second } = msg.report_equivocation;
    return { report_equivocation: { first: signIou(first), second: signIou(second) } };
  }
  return msg;
}

describe("spec/scenarios.json", () => {
  it("has the nine runs", () => {
    expect(file.scenarios).toHaveLength(9);
  });

  it.each(file.scenarios)("$name", async (scenario) => {
    const mock = new MockContract({ chainId, contract, startTime: 1_800_000_000 });
    mock.register("ada", { did: file.config.owner_did, kycLevel: file.config.owner_kyc_level });
    for (const [name, amount] of Object.entries(scenario.initial_wallets)) {
      mock.fund(name, BigInt(amount));
    }

    for (const [index, step] of scenario.steps.entries()) {
      if (step.advance_seconds !== undefined) mock.advance(step.advance_seconds);
      if (!step.execute) continue;
      const { sender, funds, msg } = step.execute;
      // "$block_time+600" stands for the block time of the step, plus ten minutes.
      const expected = JSON.parse(
        JSON.stringify(step.expect_events ?? []).replaceAll(
          '"$block_time+600"',
          JSON.stringify(String(mock.now() + 600)),
        ),
      ) as ContractEvent[];
      const run = mock.as(sender).execute(prepare(msg), BigInt(funds ?? 0));
      if (step.expect_error) await expect(run, `step ${index}`).rejects.toThrow();
      else expect((await run).events, `step ${index}`).toEqual(expected);
    }

    const { passport, wallets, contract_balance } = scenario.expect_final;
    expect(await mock.as("ada").passport("1")).toMatchObject(passport);
    for (const [name, amount] of Object.entries(wallets)) {
      expect(mock.balanceOf(name).toString(), name).toBe(amount);
    }
    expect(mock.contractBalance().toString()).toBe(contract_balance);
  });
});
