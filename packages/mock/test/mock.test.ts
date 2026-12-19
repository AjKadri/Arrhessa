import { readFileSync } from "node:fs";
import { secp256k1 } from "@noble/curves/secp256k1.js";
import { sign, type ExecuteMsg, type SignedIou } from "@arrhessa/core";
import Ajv2020 from "ajv/dist/2020.js";
import { beforeEach, describe, expect, it } from "vitest";
import { MockContract } from "../src/index.ts";

// TEST KEY ONLY.
const key = new Uint8Array(32).fill(0x11);
const pubkey = Buffer.from(secp256k1.getPublicKey(key, true)).toString("base64");
const chainId = "mechain_400-1";
const contract = "me1mockcontract";
const midnight = 1_800_057_600; // a UTC day boundary

function iou(payee: string, seq: number, cumulative: number, passportId = 1): SignedIou {
  const { signature } = sign(
    {
      chainId,
      contract,
      passportId: BigInt(passportId),
      payee,
      cumulativeAmount: BigInt(cumulative),
      seq: BigInt(seq),
    },
    key,
  );
  return {
    passport_id: String(passportId),
    payee,
    seq: String(seq),
    cumulative_amount: String(cumulative),
    signature: Buffer.from(signature).toString("base64"),
  };
}

const create = (dailyCap = "1000"): ExecuteMsg => ({
  create_passport: {
    agent_pubkey: pubkey,
    budget: "1000",
    bond: "100",
    per_call_cap: "100",
    daily_cap: dailyCap,
    allowed: [{ payee: "api", allowance: "500" }],
  },
});

let mock: MockContract;
const run = (msg: ExecuteMsg, sender = "ada", funds = 0n) => mock.as(sender).execute(msg, funds);
const settle = async (seq: number, cumulative: number, payee = "api") =>
  (await run({ settle: { iou: iou(payee, seq, cumulative) } }, payee)).events.map((e) => e.type);

beforeEach(async () => {
  mock = new MockContract({ chainId, contract, startTime: midnight - 10 });
  mock.register("ada", { did: "2612110000001", kycLevel: "1" });
  mock.fund("ada", 10_000n);
  await run(create("150"), "ada", 1100n);
});

describe("daily cap", () => {
  it("resets at UTC midnight by block time", async () => {
    expect(await settle(1, 100)).toEqual(["settled"]);
    mock.advance(10);
    expect((await mock.as("ada").passport("1")).spent_today).toBe("0");
    expect(await settle(2, 200)).toEqual(["settled"]);
  });
});

describe("slashing", () => {
  it("stops at the bond left and never slashes the same IOU twice", async () => {
    await run({ set_caps: { passport_id: "1", per_call_cap: "100", daily_cap: "50" } });
    await run({ deposit: { passport_id: "1", target: "budget" } }, "ada", 1n);
    expect(await settle(2, 130)).toEqual(["refused", "strike", "slashed"]);
    expect(mock.balanceOf("api")).toBe(100n);
    expect((await mock.as("ada").passport("1")).bond).toBe("0");
    expect(await settle(2, 130)).toEqual([]);
    expect(await settle(3, 230)).toEqual(["refused", "strike"]);
  });

  it("applies the daily cap to what is left after the per-call cap", async () => {
    expect(await settle(1, 400)).toEqual(["settled", "refused", "strike"]);
    expect(await settle(2, 900)).toEqual(["refused", "strike", "slashed"]);
  });

  it("pays the equivocation reward once and nothing for an unlisted payee", async () => {
    const report = async (payee: string, seq: number) =>
      (
        await run(
          {
            report_equivocation: {
              first: iou(payee, seq, 90000),
              second: iou(payee, seq, 80000),
            },
          },
          "thief",
        )
      ).events.map((e) => e.type);
    await run({ set_caps: { passport_id: "1", per_call_cap: "5", daily_cap: "150" } });
    expect(await report("thief", 1)).toEqual(["strike"]);
    expect(await report("api", 1)).toEqual(["strike", "slashed", "slashed"]);
    expect(await report("api", 2)).toEqual(["strike", "frozen"]);
    expect(mock.balanceOf("thief")).toBe(10n);
  });
});

describe("strikes follow the DID", () => {
  it("freezes every passport of the DID and blocks a new one from another wallet", async () => {
    mock.register("ada2", { did: "2612110000001", kycLevel: "1" });
    mock.fund("ada2", 5000n);
    await run(create(), "ada2", 1100n);
    await settle(1, 101);
    await settle(2, 300);
    await settle(3, 1, "nobody");
    expect((await mock.as("ada2").passport("2")).status).toBe("frozen");
    await expect(run(create(), "ada2", 1100n)).rejects.toThrow("frozen");
  });
});

describe("after a freeze", () => {
  it("pays nothing from the bond for a settle or an equivocation report", async () => {
    await settle(1, 1, "nobody");
    await settle(2, 2, "nobody");
    await settle(3, 3, "nobody");
    // A frozen DID takes no more strikes: the violation is refused and nothing else happens.
    expect(await settle(100, 5000)).toEqual(["refused"]);
    const { events } = await run(
      { report_equivocation: { first: iou("api", 200, 9000), second: iou("api", 200, 8000) } },
      "thief",
    );
    expect(events.map((e) => e.type)).toEqual([]);
    expect((await mock.as("ada").passport("1")).bond).toBe("100");
    expect((await mock.as("ada").passport("1")).strikes).toBe(3);
  });
});

describe("allowance", () => {
  it("is per payee and not held back from the budget", async () => {
    const view = await mock.as("api").verify("1", "api");
    expect(view).toMatchObject({ payee_allowed: true, payee_allowance: "500" });
    expect(view.passport.budget_remaining).toBe("1000");
    expect((await mock.as("x").verify("1", "x")).payee_allowance).toBe("0");
  });
});

describe("errors change nothing", () => {
  const state = async () => [
    await mock.as("ada").passport("1"),
    mock.balanceOf("ada"),
    mock.balanceOf("eve"),
    mock.contractBalance(),
  ];

  it.each<[string, () => Promise<unknown>]>([
    ["a non-owner revoke", () => run({ revoke: { passport_id: "1" } }, "eve")],
    ["no ME ID", () => run(create(), "eve")],
    ["wrong funds", () => run(create(), "ada", 1n)],
    ["more funds than the wallet holds", () => run(create(), "ada", 100_000n)],
    ["a forged signature", () => run({ settle: { iou: { ...iou("api", 1, 5), seq: "2" } } })],
    ["seq 0", () => run({ settle: { iou: iou("api", 0, 5) } })],
    ["an unknown passport", () => run({ settle: { iou: iou("api", 1, 5, 9) } })],
    [
      "two equal IOUs as equivocation",
      () => run({ report_equivocation: { first: iou("api", 1, 5), second: iou("api", 1, 5) } }),
    ],
  ])("%s", async (_name, attempt) => {
    const before = await state();
    await expect(attempt()).rejects.toThrow();
    expect(await state()).toEqual(before);
  });
});

describe("every message, response and event matches spec/contract-api.json", () => {
  const schema = JSON.parse(
    readFileSync(new URL("../../../spec/contract-api.json", import.meta.url), "utf8"),
  ) as object;
  const ajv = new Ajv2020({ strict: false }).addSchema(schema, "api");
  const check = (def: string, value: unknown) => {
    const valid = ajv.validate(`api#/$defs/${def}`, value);
    expect(valid, `${def}: ${ajv.errorsText()}`).toBe(true);
  };

  it("holds across a run that uses all eight messages and all eight events", async () => {
    const seen = new Set<string>();
    const send = async (msg: ExecuteMsg, sender = "ada", funds = 0n) => {
      check("ExecuteMsg", msg);
      for (const event of (await run(msg, sender, funds)).events) {
        seen.add(event.type);
        check(`Events/properties/${event.type}`, event.attributes);
      }
    };
    await send(create(), "ada", 1100n);
    await send({ deposit: { passport_id: "1", target: "budget" } }, "ada", 5n);
    await send({ set_caps: { passport_id: "1", per_call_cap: "10", daily_cap: "500" } });
    await send({
      set_allowed: { passport_id: "1", allowed: [{ payee: "api", allowance: "50" }] },
    });
    await send({ settle: { iou: iou("api", 1, 10) } });
    await send({
      report_equivocation: { first: iou("api", 2, 15), second: iou("api", 2, 20) },
    });
    await send({ settle: { iou: iou("api", 3, 99) } });
    await send({ settle: { iou: iou("api", 4, 199) } });
    await send({ revoke: { passport_id: "1" } });
    mock.advance(601);
    await send({ withdraw: { passport_id: "1" } });
    expect([...seen].sort()).toEqual([
      "frozen",
      "passport_created",
      "refused",
      "revoked",
      "settled",
      "slashed",
      "strike",
      "withdrawn",
    ]);

    const client = mock.as("ada");
    check("VerifyResponse", await client.verify("1", "api"));
    check("PassportResponse", await client.passport("1"));
    check("PassportByDidResponse", await client.passportByDid("2612110000001"));
  });
});
