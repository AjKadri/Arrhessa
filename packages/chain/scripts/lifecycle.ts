// Creates a small passport on testnet, adds to its budget, revokes it, waits out the grace period
// and withdraws, saving every transaction hash, passport state and the owner's balance. No calls
// are paid and nothing is refused, so it adds no strike.
//
//   OWNER_MNEMONIC=... node scripts/lifecycle.ts        (from packages/chain)
//
// The owner needs a testnet ME ID and about 0.11 MEC. All but the fees comes back at the end.
// At most one request a second goes to the testnet, and the first 403 or 429 stops the run.
import { mkdirSync, writeFileSync } from "node:fs";
import { addressOf, publicKeyOf, type Passport } from "@arrhessa/core";
import { sha256 } from "@cosmjs/crypto";
import { fromBase64, toBase64, toHex } from "@cosmjs/encoding";
import { CosmWasmClient } from "@cosmjs/cosmwasm-stargate";
import { AuthInfo, TxRaw } from "cosmjs-types/cosmos/tx/v1beta1/tx";
import { chainContractClient, DEPLOYMENT, keyFromMnemonic } from "../src/index.ts";

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

const sent: { hash: string; fee: string }[] = [];
const realFetch = globalThis.fetch;
let turn: Promise<unknown> = Promise.resolve();
globalThis.fetch = (input, init) => {
  const response = turn.then(async () => {
    await sleep(1100);
    const body = typeof init?.body === "string" ? init.body : "";
    if (body.includes('"broadcast_tx_sync"')) {
      const bytes = fromBase64((JSON.parse(body) as { params: { tx: string } }).params.tx);
      const fee = AuthInfo.decode(TxRaw.decode(bytes).authInfoBytes).fee!.amount[0]!.amount;
      sent.push({ hash: toHex(sha256(bytes)).toUpperCase(), fee });
      console.log(`sending ${sent.at(-1)!.hash}`);
    }
    const result = await realFetch(input, init);
    if (result.status === 403 || result.status === 429) {
      console.error(`the testnet answered ${result.status}; stopping`);
      process.exit(2);
    }
    return result;
  });
  turn = response.catch(() => {});
  return response;
};

const mnemonic = process.env["OWNER_MNEMONIC"];
if (!mnemonic) throw new Error("OWNER_MNEMONIC is not set");
const key = await keyFromMnemonic(mnemonic);
const owner = addressOf(publicKeyOf(key));
const expected = process.env["OWNER_ADDRESS"];
if (expected && owner !== expected) throw new Error(`the phrase is for ${owner}, not ${expected}`);

const chain = await CosmWasmClient.connect(DEPLOYMENT.rpc);
const balance = async () => BigInt((await chain.getBalance(owner, DEPLOYMENT.denom)).amount);
const client = chainContractClient({ privateKey: key });

const startedAt = new Date().toISOString();
const record = {
  run: "create, deposit, revoke and withdraw through packages/chain",
  chainId: DEPLOYMENT.chainId,
  contract: DEPLOYMENT.contract,
  codeId: DEPLOYMENT.codeId,
  owner,
  passportId: "",
  startedAt,
  result: "RUNNING",
  balanceBefore: "",
  balanceAfter: "",
  fees: "",
  steps: [] as Record<string, unknown>[],
};
const runs = new URL("../runs/", import.meta.url);
mkdirSync(runs, { recursive: true });
const out = new URL(`lifecycle-${startedAt.replace(/[:.]/g, "-")}.json`, runs);
const save = () => writeFileSync(out, JSON.stringify(record, null, 2) + "\n");

async function step(name: string, run: () => ReturnType<typeof client.execute>) {
  const { events, txHash } = await run();
  if (name === "create") {
    record.passportId = events.find((e) => e.type === "passport_created")!.attributes[
      "passport_id"
    ]!;
  }
  const passport: Passport = await client.passport(record.passportId);
  const entry = { name, txHash, events, passport, ownerBalance: String(await balance()) };
  record.steps.push(entry);
  save();
  console.log(JSON.stringify(entry));
  return { events, passport };
}

function check(what: string, got: unknown, want: unknown) {
  if (got !== want) throw new Error(`${what} is ${String(got)}, expected ${String(want)}`);
}

record.balanceBefore = String(await balance());
console.log(`owner ${owner}, ${record.balanceBefore} umec`);

// The agent key is thrown away: this passport never pays for anything.
const agentKey = crypto.getRandomValues(new Uint8Array(32));
const payees = [
  "me19s0ncswkfjkxptfw62jmhgzls6hpjr22gz5334",
  "me1x6ycgn0wmhtxgw0p8vercu8uzsuqnrryt8lwnp",
];
const created = await step("create", () =>
  client.execute(
    {
      create_passport: {
        agent_pubkey: toBase64(publicKeyOf(agentKey)),
        budget: "5000000",
        bond: "4000000",
        per_call_cap: "1000000",
        daily_cap: "6000000",
        allowed: payees.map((payee) => ({ payee, allowance: "2000000" })),
      },
    },
    9_000_000n,
  ),
);
check("status", created.passport.status, "active");
check("budget", created.passport.budget_remaining, "5000000");

const id = record.passportId;
const deposited = await step("deposit", () =>
  client.execute({ deposit: { passport_id: id, target: "budget" } }, 1_000_000n),
);
check("budget", deposited.passport.budget_remaining, "6000000");

const revoked = await step("revoke", () => client.execute({ revoke: { passport_id: id } }));
check("status", revoked.passport.status, "revoked");
const opens =
  Number(revoked.events.find((e) => e.type === "revoked")!.attributes["withdraw_after"]) * 1000;
console.log(`withdraw opens at ${new Date(opens).toISOString()}`);
await sleep(opens - Date.now() + 30_000);

const withdrawn = await step("withdraw", () => client.execute({ withdraw: { passport_id: id } }));
check("budget", withdrawn.passport.budget_remaining, "0");
check("bond", withdrawn.passport.bond, "0");

record.balanceAfter = String(await balance());
record.fees = String(sent.reduce((sum, tx) => sum + BigInt(tx.fee), 0n));
record.result = "PASS";
save();
console.log(
  `passport ${id}: balance ${record.balanceBefore} -> ${record.balanceAfter}, fees ${record.fees}`,
);
