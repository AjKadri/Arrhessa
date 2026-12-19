// Runs spec/scenarios.json on testnet through packages/chain and saves every transaction hash.
//
//   pnpm --filter @arrhessa/chain scenarios        (SCALE=100 by default, ONLY=name,name)
//
// SCENARIO_MNEMONIC is the owner: it needs a testnet ME ID and MEC. Each scenario gets its own
// contract from the deployed code, so strikes never carry over.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { readMeId, sign, type ContractEvent, type ExecuteMsg } from "@arrhessa/core";
import { Bip39, EnglishMnemonic, Secp256k1, Slip10, Slip10Curve, stringToPath } from "@cosmjs/crypto";
import { chainContractClient, DEPLOYMENT, inTurn, send, signer } from "../src/index.ts";

interface Step {
  advance_seconds?: number;
  execute?: { sender: string; funds?: string; msg: Record<string, Record<string, unknown>> };
  expect_events?: ContractEvent[];
  expect_error?: boolean;
}
interface Scenario {
  name: string;
  steps: Step[];
  initial_wallets: Record<string, string>;
  expect_final: {
    passport: Record<string, string | number>;
    wallets: Record<string, string>;
    contract_balance: string;
  };
}

const root = new URL("../../../", import.meta.url);
const spec = JSON.parse(readFileSync(new URL("spec/scenarios.json", root), "utf8")) as {
  config: { owner_did: string };
  test_agent_private_key_hex: string;
  scenarios: Scenario[];
};
const mnemonic = process.env["SCENARIO_MNEMONIC"];
if (!mnemonic) throw new Error("SCENARIO_MNEMONIC is not set");
const scale = BigInt(process.env["SCALE"] ?? "100");
const only = process.env["ONLY"]?.split(",");
const rest = process.env["REST_URL"] || "https://beta-hub-1317.explorer-testnet.me";
const GRACE = 600;

const seed = await Bip39.mnemonicToSeed(new EnglishMnemonic(mnemonic));
const key = (index: number) =>
  Slip10.derivePath(Slip10Curve.Secp256k1, seed, stringToPath(`m/44'/118'/0'/0/${index}`)).privkey;
const agentKey = Buffer.from(spec.test_agent_private_key_hex, "hex");
const agentPubkey = Buffer.from(
  Secp256k1.compressPubkey((await Secp256k1.makeKeypair(agentKey)).pubkey),
).toString("base64");

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));
const balance = async (address: string) => {
  const response = await fetch(`${rest}/cosmos/bank/v1beta1/balances/${address}`);
  const { balances } = (await response.json()) as { balances: { denom: string; amount: string }[] };
  return BigInt(balances.find((b) => b.denom === DEPLOYMENT.denom)?.amount ?? "0");
};

const AMOUNTS = new Set(
  "funds budget bond per_call_cap daily_cap allowance cumulative_amount paid budget_remaining amount bond_remaining spent_today contract_balance".split(
    " ",
  ),
);
/** Divides every amount by SCALE, refusing any that does not divide exactly. */
function scaled(value: unknown, name = ""): unknown {
  if (Array.isArray(value)) return value.map((v) => scaled(v, name));
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [
        k,
        scaled(v, name === "wallets" || k === "initial_wallets" ? "amount" : k),
      ]),
    );
  }
  if (typeof value !== "string" || !AMOUNTS.has(name)) return value;
  if (BigInt(value) % scale !== 0n) throw new Error(`${value} does not divide by SCALE=${scale}`);
  return String(BigInt(value) / scale);
}

const owner = await signer(key(0));
const me = await readMeId(rest, owner.address);
if (!me) throw new Error(`${owner.address} has no ME ID`);
const scenarios = spec.scenarios
  .map((s) => scaled(s) as Scenario)
  .filter((s) => !only || only.includes(s.name));
const startBalance = await balance(owner.address);
console.log(`owner ${owner.address} (DID ${me.did}), ${startBalance} umec, SCALE=${scale}`);

const record = {
  run: "spec scenarios through packages/chain",
  chainId: DEPLOYMENT.chainId,
  codeId: DEPLOYMENT.codeId,
  owner: owner.address,
  ownerDid: me.did,
  scale: String(scale),
  startedAt: new Date().toISOString(),
  result: "RUNNING",
  funding: [] as string[],
  scenarios: [] as Record<string, unknown>[],
  cleanup: [] as Record<string, string>[],
};
mkdirSync(new URL("packages/chain/runs/", root), { recursive: true });
const out = new URL(
  `packages/chain/runs/scenarios-${record.startedAt.replace(/[:.]/g, "-")}.json`,
  root,
);
const save = () => writeFileSync(out, JSON.stringify(record, null, 2) + "\n");

// Only accounts that send something other than a settle need gas; anyone may submit a settle, so
// the owner does, and each payee's balance changes by exactly what the contract paid it.
const ACCOUNTS = ["summarise", "translate", "stranger", "reporter"];
const gasSenders = new Set<string>();
const plans: {
  scenario: Scenario;
  names: Record<string, string>;
  keys: Record<string, Uint8Array>;
}[] = [];
for (const scenario of scenarios) {
  const names: Record<string, string> = { ada: owner.address };
  const keys: Record<string, Uint8Array> = { ada: key(0) };
  for (const [j, name] of ACCOUNTS.entries()) {
    keys[name] = key(10 + 4 * spec.scenarios.findIndex((s) => s.name === scenario.name) + j);
    names[name] = (await signer(keys[name]!)).address;
  }
  for (const step of scenario.steps) {
    const who = step.execute?.sender;
    if (who && who !== "ada" && !step.execute!.msg["settle"]) gasSenders.add(names[who]!);
  }
  plans.push({ scenario, names, keys });
}
if (gasSenders.size) {
  const sends = [...gasSenders].map((toAddress) => ({
    typeUrl: "/cosmos.bank.v1beta1.MsgSend",
    value: {
      fromAddress: owner.address,
      toAddress,
      amount: [{ denom: DEPLOYMENT.denom, amount: "200000" }],
    },
  }));
  const tx = await inTurn(owner.address, () => send(owner.client, owner.address, sends));
  record.funding.push(tx.hash);
  save();
}

const sorted = (events: ContractEvent[]) =>
  JSON.stringify(
    events.map((e) => [e.type, Object.entries(e.attributes).sort(([a], [b]) => a.localeCompare(b))]),
  );

async function run({ scenario, names, keys }: (typeof plans)[number]) {
  const failures: string[] = [];
  const steps: Record<string, unknown>[] = [];
  const { contractAddress, transactionHash } = await inTurn(owner.address, () =>
    owner.client.instantiate(
      owner.address,
      DEPLOYMENT.codeId,
      { denom: DEPLOYMENT.denom, min_kyc_level: null },
      `arrhessa scenario ${scenario.name}`,
      { gas: "400000", amount: [{ denom: DEPLOYMENT.denom, amount: "40000" }] },
      { admin: owner.address },
    ),
  );
  const result = {
    name: scenario.name,
    result: "RUNNING",
    contract: contractAddress,
    instantiateTx: transactionHash,
    steps,
    failures,
  };
  record.scenarios.push(result);
  save();
  const client = (name: string) =>
    chainContractClient({ contract: contractAddress, privateKey: keys[name]! });
  const before: Record<string, bigint> = {};
  for (const name of ACCOUNTS) before[name] = await balance(names[name]!);

  const substitute = (value: unknown): unknown => {
    if (value === "$agent_pubkey") return agentPubkey;
    if (value === spec.config.owner_did) return me!.did;
    if (typeof value === "string") return names[value] ?? value;
    if (Array.isArray(value)) return value.map(substitute);
    if (value && typeof value === "object") {
      return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, substitute(v)]));
    }
    return value;
  };
  /** The block time, in seconds, of the block a transaction landed in. */
  const blockSeconds = async (hash: string): Promise<number> => {
    const call = async <T>(path: string): Promise<T> =>
      ((await (await fetch(`${DEPLOYMENT.rpc}${path}`)).json()) as { result: T }).result;
    const { height } = await call<{ height: string }>(`/tx?hash=0x${hash}`);
    const { header } = await call<{ header: { time: string } }>(`/header?height=${height}`);
    return Math.floor(Date.parse(header.time) / 1000);
  };
  const signIou = (iou: Record<string, string>) => ({
    ...iou,
    signature: Buffer.from(
      sign(
        {
          chainId: DEPLOYMENT.chainId,
          contract: contractAddress,
          passportId: BigInt(iou["passport_id"]!),
          payee: iou["payee"]!,
          cumulativeAmount: BigInt(iou["cumulative_amount"]!),
          seq: BigInt(iou["seq"]!),
        },
        agentKey,
      ).signature,
    ).toString("base64"),
  });

  // Virtual seconds from the file, and the real time each grace period started.
  let virtual = 0;
  const graces: { at: number; real: number }[] = [];
  for (const [i, step] of scenario.steps.entries()) {
    if (step.advance_seconds !== undefined) {
      virtual += step.advance_seconds;
      continue;
    }
    // Wait only for graces the file says are over by now; steps inside one must not wait.
    const until = Math.max(
      0,
      ...graces.filter((g) => virtual - g.at > GRACE).map((g) => g.real + (GRACE + 15) * 1000),
    );
    if (until > Date.now()) await sleep(until - Date.now());

    const { sender, funds, msg } = step.execute!;
    const kind = Object.keys(msg)[0]!;
    const message = substitute(msg) as Record<string, Record<string, unknown>>;
    if (kind === "settle") message["settle"] = { iou: signIou(message["settle"]!["iou"] as never) };
    if (kind === "report_equivocation") {
      const { first, second } = message[kind] as Record<string, Record<string, string>>;
      message[kind] = { first: signIou(first!), second: signIou(second!) };
    }
    const from = kind === "settle" ? "ada" : sender;
    const entry: Record<string, unknown> = { step: i + 1, sender, sentBy: from, msg: kind };
    try {
      const { events, txHash } = await client(from).execute(
        message as unknown as ExecuteMsg,
        BigInt(funds ?? "0"),
      );
      entry["tx"] = txHash;
      entry["events"] = events;
      // "$block_time+600" is the block time of this step, plus the ten minutes of grace.
      let expected = JSON.stringify(step.expect_events ?? []);
      if (expected.includes("$block_time+600")) {
        const seconds = await blockSeconds(txHash!);
        expected = expected.replaceAll('"$block_time+600"', JSON.stringify(String(seconds + 600)));
      }
      const want = substitute(JSON.parse(expected)) as ContractEvent[];
      if (step.expect_error) failures.push(`step ${i + 1}: expected an error, it succeeded`);
      else if (sorted(events) !== sorted(want)) {
        failures.push(`step ${i + 1}: got ${JSON.stringify(events)}, want ${JSON.stringify(want)}`);
      }
      if (kind === "revoke" || events.some((e) => e.type === "frozen")) {
        graces.push({ at: virtual, real: Date.now() });
      }
    } catch (error) {
      const text = (error as Error).message;
      // Only the contract refusing counts; a network or account error proves nothing.
      if (step.expect_error && /execute wasm contract failed/.test(text)) {
        entry["refused"] = text.slice(0, 250);
      } else failures.push(`step ${i + 1}: ${text.slice(0, 300)}`);
    }
    steps.push(entry);
    save();
    console.log(`${scenario.name} step ${i + 1}: ${sender} ${kind} ${entry["tx"] ?? "refused"}`);
  }

  const want = substitute(scenario.expect_final) as Scenario["expect_final"];
  const passport = await client("ada").passport("1");
  for (const [field, value] of Object.entries(want.passport)) {
    const got = passport[field as keyof typeof passport];
    if (got !== value) failures.push(`final ${field}: got ${String(got)}, want ${value}`);
  }
  for (const [name, total] of Object.entries(want.wallets)) {
    if (name === "ada") continue;
    const gas = gasSenders.has(names[name]!);
    const expected = BigInt(total) - BigInt(scenario.initial_wallets[name] ?? "0");
    const change = (await balance(names[name]!)) - before[name]!;
    // An account that pays its own gas has a changed balance for that reason too.
    if (!gas && change !== expected) failures.push(`${name} received ${change}, want ${expected}`);
    if (gas && expected > 0n && change <= 0n) failures.push(`${name} was not paid`);
  }
  const held = await balance(contractAddress);
  if (String(held) !== want.contract_balance) {
    failures.push(`contract holds ${held}, want ${want.contract_balance}`);
  }
  result.result = failures.length ? "FAIL" : "PASS";
  save();
  console.log(`${result.result} ${scenario.name} ${failures.join("; ")}`);
}

/** Revokes and withdraws what a scenario's passport still holds. */
async function giveBack(contract: string) {
  const client = chainContractClient({ contract, privateKey: key(0) });
  const passport = await client.passport("1").catch(() => null);
  if (!passport || BigInt(passport.budget_remaining) + BigInt(passport.bond) === 0n) return;
  const note: Record<string, string> = { contract };
  record.cleanup.push(note);
  try {
    note["revokeTx"] = (await client.execute({ revoke: { passport_id: "1" } })).txHash!;
  } catch {
    // already revoked
  }
  for (let tries = 0; tries < 50; tries++) {
    try {
      note["withdrawTx"] = (await client.execute({ withdraw: { passport_id: "1" } })).txHash!;
      return save();
    } catch (error) {
      note["error"] = (error as Error).message.slice(0, 200);
      await sleep(20_000);
    }
  }
  save();
}

const outcomes = await Promise.allSettled(plans.map(run));
for (const o of outcomes) if (o.status === "rejected") console.error(o.reason);
const passed = record.scenarios.filter((s) => s["result"] === "PASS").length;
record.result = passed === scenarios.length ? "PASS" : "FAIL";
save();
console.log(`${record.result} ${passed}/${scenarios.length}; saved ${out.pathname}`);
await Promise.all(record.scenarios.map((s) => giveBack(s["contract"] as string)));
save();
console.log(`cleanup done, owner balance ${await balance(owner.address)} umec`);
process.exitCode = record.result === "PASS" ? 0 : 1;
