#!/usr/bin/env node
// Arrhessa passport contract on ME testnet (Lane A).
//
//   node passport.mjs address   prints the addresses this script uses (never the words)
//   node passport.mjs deploy    stores and instantiates contracts/arrhessa-passport, saves deployment.json
//   node passport.mjs basics    checks create, deposit, caps, payees, revoke and withdraw on the deployed
//                               contract and writes a run record to runs/ (takes about 11 minutes,
//                               because withdraw only opens 10 minutes after revoke)
//
// Config comes from the repo's .env (CHAIN_ID, RPC_URL, REST_URL, DENOM, BECH32_PREFIX, GAS_PRICE,
// MIN_KYC_LEVEL), falling back to the testnet endpoints in AGENTS.md. Your key is the same mnemonic
// file Gate 0 used: PASSPORT_KEY_FILE, else GATE0_KEY_FILE, else ~/.config/arrhessa/lane-a.mnemonic.
// The words are never printed or written anywhere.
//
// From that one mnemonic the script derives four accounts on the standard Cosmos path:
//   #0 owner (pays gas and funds the passport; needs MEC and a testnet ME ID)
//   #1, #2 two payee addresses (receive nothing in this run, need no funds)
//   #3 the agent key (only its public key is registered on the passport)
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DirectSecp256k1HdWallet, makeCosmoshubPath } from "@cosmjs/proto-signing";
import { GasPrice } from "@cosmjs/stargate";
import { CosmWasmClient, SigningCosmWasmClient } from "@cosmjs/cosmwasm-stargate";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "../..");
const WASM = path.join(ROOT, "contracts/arrhessa-passport/artifacts/arrhessa_passport.wasm");
const DEPLOYMENT = path.join(HERE, "deployment.json");
const RUNS = path.join(HERE, "runs");

const envFile = path.join(ROOT, ".env");
if (fs.existsSync(envFile)) process.loadEnvFile(envFile);

const NET = {
  chainId: process.env.CHAIN_ID || "mechain_400-1",
  rpc: process.env.RPC_URL || "https://beta-hub-26657.explorer-testnet.me",
  rest: (process.env.REST_URL || "https://beta-hub-1317.explorer-testnet.me").replace(/\/$/, ""),
  denom: process.env.DENOM || "",
  prefix: process.env.BECH32_PREFIX || "",
  gasPrice: process.env.GAS_PRICE || "",
};
const KEY_FILE =
  process.env.PASSPORT_KEY_FILE || process.env.GATE0_KEY_FILE || path.join(os.homedir(), ".config/arrhessa/lane-a.mnemonic");

// Small amounts in base units (MEC has 8 decimals): the whole run locks 0.032 MEC and returns it.
const AMOUNTS = {
  budget: "1000000",
  bond: "2000000",
  perCallCap: "100000",
  dailyCap: "500000",
  allowance: "300000",
  deposit: "100000",
};

// ---------------- REST ----------------

async function rest(p) {
  let res;
  try {
    res = await fetch(NET.rest + p, { signal: AbortSignal.timeout(15_000) });
  } catch (e) {
    throw new Error(`REST unreachable (${NET.rest}${p}): ${e.cause?.code ?? e.message}`);
  }
  const text = await res.text();
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    body = { raw: text.slice(0, 300) };
  }
  return { ok: res.ok, status: res.status, body };
}

const KYC = { KYC_LEVEL_NONE: 0, KYC_LEVEL_ONE: 1, KYC_LEVEL_TWO: 2, KYC_LEVEL_THREE: 3, KYC_LEVEL_FOUR: 4, KYC_LEVEL_FIVE: 5 };

async function restMeId(address) {
  const { ok, body, status } = await rest(`/metaearth/did/did?address=${encodeURIComponent(address)}`);
  const info = body?.info;
  if (ok && info?.did) {
    const level = typeof info.kycLevel === "number" ? info.kycLevel : KYC[String(info.kycLevel).trim()];
    return { found: true, did: info.did, active: info.status === "DID_STATUS_ACTIVE" || info.status === 1, kyc_level: level ?? null };
  }
  return { found: false, status, error: body?.message ?? JSON.stringify(body).slice(0, 300) };
}

async function resolveNet() {
  const node = await rest("/cosmos/base/tendermint/v1beta1/node_info");
  const bech = await rest("/cosmos/auth/v1beta1/bech32");
  const staking = await rest("/cosmos/staking/v1beta1/params");
  const chainId = node.body?.default_node_info?.network ?? null;
  if (!NET.prefix) NET.prefix = bech.body?.bech32_prefix || "me";
  if (!NET.denom) NET.denom = staking.body?.params?.bond_denom || "umec";
  if (!NET.gasPrice) NET.gasPrice = `0.1${NET.denom}`;
  if (chainId && chainId !== NET.chainId) throw new Error(`CHAIN_ID is ${NET.chainId} but the REST node reports ${chainId}`);
}

// ---------------- keys ----------------

function readMnemonic() {
  if (!fs.existsSync(KEY_FILE)) {
    throw new Error(`no key file at ${KEY_FILE}. Use the same mnemonic file as Gate 0, or set PASSPORT_KEY_FILE.`);
  }
  if (process.platform !== "win32" && fs.statSync(KEY_FILE).mode & 0o077) {
    console.error(`warning: ${KEY_FILE} is readable by other users; run: chmod 600 ${KEY_FILE}`);
  }
  const words = fs.readFileSync(KEY_FILE, "utf8").trim().split(/\s+/);
  if (![12, 15, 18, 21, 24].includes(words.length) || !words.every((w) => /^[a-z]+$/.test(w))) {
    throw new Error(`${KEY_FILE} is not a 12-24 word mnemonic (contents not shown)`);
  }
  return words.join(" ");
}

async function accounts() {
  const wallet = await DirectSecp256k1HdWallet.fromMnemonic(readMnemonic(), {
    prefix: NET.prefix,
    hdPaths: [0, 1, 2, 3].map((i) => makeCosmoshubPath(i)),
  });
  const [owner, payeeA, payeeB, agent] = await wallet.getAccounts();
  return { wallet, owner, payeeA, payeeB, agent };
}

async function signer() {
  const acc = await accounts();
  const client = await SigningCosmWasmClient.connectWithSigner(NET.rpc, acc.wallet, { gasPrice: GasPrice.fromString(NET.gasPrice) });
  return { ...acc, client };
}

const b64 = (u8) => Buffer.from(u8).toString("base64");

// ---------------- commands ----------------

async function cmdAddress() {
  await resolveNet();
  const { owner, payeeA, payeeB, agent } = await accounts();
  console.log(`owner   ${owner.address}  (needs MEC and a testnet ME ID)`);
  console.log(`payee A ${payeeA.address}`);
  console.log(`payee B ${payeeB.address}`);
  console.log(`agent   ${agent.address}  (public key ${b64(agent.pubkey)})`);
}

async function cmdDeploy() {
  if (!fs.existsSync(WASM)) throw new Error(`no ${path.relative(process.cwd(), WASM)}: run \`npm run build\` first`);
  await resolveNet();
  const { owner, client } = await signer();
  const bal = await client.getBalance(owner.address, NET.denom);
  console.log(`deployer ${owner.address}, balance ${bal.amount}${bal.denom}`);
  if (bal.amount === "0") throw new Error("this wallet has no gas: get testnet MEC from the faucet first");

  const wasm = fs.readFileSync(WASM);
  console.log(`storing ${wasm.length} bytes...`);
  const up = await client.upload(owner.address, wasm, "auto", "arrhessa passport");
  console.log(`  code id ${up.codeId}, tx ${up.transactionHash}`);
  const minKyc = process.env.MIN_KYC_LEVEL ? Number(process.env.MIN_KYC_LEVEL) : null;
  const msg = { denom: NET.denom, min_kyc_level: minKyc };
  const inst = await client.instantiate(owner.address, up.codeId, msg, "arrhessa-passport", "auto", { admin: owner.address });
  console.log(`  contract ${inst.contractAddress}, tx ${inst.transactionHash}`);

  const record = {
    chainId: NET.chainId,
    codeId: up.codeId,
    contract: inst.contractAddress,
    instantiateMsg: msg,
    deployer: owner.address,
    storeTx: up.transactionHash,
    instantiateTx: inst.transactionHash,
    wasmSha256: up.checksum,
    deployedAt: new Date().toISOString(),
  };
  fs.writeFileSync(DEPLOYMENT, JSON.stringify(record, null, 2) + "\n");
  console.log(`saved ${path.relative(process.cwd(), DEPLOYMENT)}`);
}

function eventsOf(tx, type) {
  return tx.events
    .filter((e) => e.type === type)
    .map((e) => Object.fromEntries(e.attributes.filter((a) => a.key !== "_contract_address" && a.key !== "msg_index").map((a) => [a.key, a.value])));
}

async function blockTime(reader) {
  const b = await reader.getBlock();
  return Math.floor(new Date(b.header.time).getTime() / 1000);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function cmdBasics() {
  if (!fs.existsSync(DEPLOYMENT)) throw new Error("no deployment.json: run `npm run deploy` first");
  const dep = JSON.parse(fs.readFileSync(DEPLOYMENT, "utf8"));
  await resolveNet();
  const { owner, payeeA, payeeB, agent, client } = await signer();
  const reader = await CosmWasmClient.connect(NET.rpc);
  const C = dep.contract;
  const checks = [];
  const txs = {};
  const check = (id, ok, detail = {}) => {
    checks.push({ id, ok, ...detail });
    console.log(`${ok ? "PASS" : "FAIL"}  ${id}`);
    for (const [k, v] of Object.entries(detail)) console.log(`      ${k}: ${typeof v === "string" ? v : JSON.stringify(v)}`);
  };
  const exec = async (name, msg, funds) => {
    const tx = await client.execute(owner.address, C, msg, "auto", undefined, funds ? [{ denom: NET.denom, amount: funds }] : undefined);
    txs[name] = tx.transactionHash;
    return tx;
  };
  const refused = async (msg) => {
    try {
      await client.execute(owner.address, C, msg, "auto");
      return null;
    } catch (e) {
      return String(e.message ?? e).slice(0, 300);
    }
  };
  const passport = (id) => reader.queryContractSmart(C, { passport: { passport_id: id } });

  console.log(`chain ${NET.chainId}, contract ${C} (code ${dep.codeId}), owner ${owner.address}\n`);
  const me = await restMeId(owner.address);
  if (!me.found) {
    console.log("INCONCLUSIVE: the owner wallet has no ME ID. Get one from the faucet's Testnet ME ID tab, then run again.");
    process.exitCode = 2;
    return;
  }
  const startBalance = BigInt((await client.getBalance(owner.address, NET.denom)).amount);
  const startContract = BigInt((await client.getBalance(C, NET.denom)).amount);

  // P1 create_passport, checked against the owner's ME ID.
  const total = (BigInt(AMOUNTS.budget) + BigInt(AMOUNTS.bond)).toString();
  const created = await exec(
    "create_passport",
    {
      create_passport: {
        agent_pubkey: b64(agent.pubkey),
        budget: AMOUNTS.budget,
        bond: AMOUNTS.bond,
        per_call_cap: AMOUNTS.perCallCap,
        daily_cap: AMOUNTS.dailyCap,
        allowed: [
          { payee: payeeA.address, allowance: AMOUNTS.allowance },
          { payee: payeeB.address, allowance: AMOUNTS.allowance },
        ],
      },
    },
    total,
  );
  const id = eventsOf(created, "wasm")[0]?.passport_id;
  let p = await passport(id);
  check("P1 create_passport: passport holds the owner's ME ID, funds and limits", Boolean(id) &&
    p.owner === owner.address && p.owner_did === me.did && p.kyc_level === String(me.kyc_level) && p.status === "active" &&
    p.budget_remaining === AMOUNTS.budget && p.bond === AMOUNTS.bond && p.agent_pubkey === b64(agent.pubkey) && p.allowed.length === 2 &&
    eventsOf(created, "wasm-settled").length === 0, { tx: created.transactionHash, passport: p, rest_me_id: me });

  // P2 passport_by_did lists it.
  const byDid = await reader.queryContractSmart(C, { passport_by_did: { did: me.did } });
  check("P2 passport_by_did: the owner's DID lists the passport", byDid.passports.some((x) => x.passport_id === id), {
    strikes: byDid.strikes,
    passports: byDid.passports.map((x) => x.passport_id),
  });

  // P3 deposit to the budget and the bond.
  const d1 = await exec("deposit_budget", { deposit: { passport_id: id, target: "budget" } }, AMOUNTS.deposit);
  const d2 = await exec("deposit_bond", { deposit: { passport_id: id, target: "bond" } }, AMOUNTS.deposit);
  p = await passport(id);
  const plus = (a) => (BigInt(a) + BigInt(AMOUNTS.deposit)).toString();
  check("P3 deposit: budget and bond grow by the deposits", p.budget_remaining === plus(AMOUNTS.budget) && p.bond === plus(AMOUNTS.bond), {
    txs: [d1.transactionHash, d2.transactionHash],
    budget_remaining: p.budget_remaining,
    bond: p.bond,
  });

  // P4 set_caps, and a bad pair is refused.
  const caps = await exec("set_caps", { set_caps: { passport_id: id, per_call_cap: "200000", daily_cap: "800000" } });
  p = await passport(id);
  const badCaps = await refused({ set_caps: { passport_id: id, per_call_cap: "3", daily_cap: "2" } });
  check("P4 set_caps: caps change, and a daily cap below the per-call cap is refused",
    p.per_call_cap === "200000" && p.daily_cap === "800000" && Boolean(badCaps), { tx: caps.transactionHash, refused: badCaps });

  // P5 set_allowed replaces the list; verify agrees.
  const list = await exec("set_allowed", { set_allowed: { passport_id: id, allowed: [{ payee: payeeA.address, allowance: "250000" }] } });
  const vA = await reader.queryContractSmart(C, { verify: { passport_id: id, payee: payeeA.address } });
  const vB = await reader.queryContractSmart(C, { verify: { passport_id: id, payee: payeeB.address } });
  check("P5 set_allowed: list replaced; verify allows payee A only",
    vA.payee_allowed === true && vA.payee_allowance === "250000" && vB.payee_allowed === false && vA.settled_seq === "0",
    { tx: list.transactionHash, verify_a: { allowed: vA.payee_allowed, allowance: vA.payee_allowance }, verify_b: { allowed: vB.payee_allowed } });

  // P6 withdraw is refused before revoke; revoke; withdraw is refused during the grace period.
  const early = await refused({ withdraw: { passport_id: id } });
  const rv = await exec("revoke", { revoke: { passport_id: id } });
  const opensAfter = Number(eventsOf(rv, "wasm")[0]?.withdraw_after);
  const inGrace = await refused({ withdraw: { passport_id: id } });
  p = await passport(id);
  check("P6 revoke: status revoked; withdraw refused before revoke and during the grace period",
    p.status === "revoked" && Boolean(early) && Boolean(inGrace), { tx: rv.transactionHash, before_revoke: early, in_grace: inGrace });

  // P7 after the grace period, withdraw returns everything.
  console.log(`\nwaiting for block time to pass ${new Date(opensAfter * 1000).toISOString()} (10 minutes after revoke)...`);
  for (;;) {
    const now = await blockTime(reader);
    if (now > opensAfter + 1) break;
    process.stdout.write(`  ${opensAfter + 2 - now}s left\r`);
    await sleep(15_000);
  }
  console.log("");
  const w = await exec("withdraw", { withdraw: { passport_id: id } });
  const ev = eventsOf(w, "wasm-withdrawn")[0] ?? {};
  p = await passport(id);
  const endContract = BigInt((await client.getBalance(C, NET.denom)).amount);
  check("P7 withdraw: remaining budget and bond go back to the owner",
    ev.budget === plus(AMOUNTS.budget) && ev.bond === plus(AMOUNTS.bond) && p.budget_remaining === "0" && p.bond === "0" && endContract === startContract,
    { tx: w.transactionHash, event: ev, contract_balance_before: String(startContract), contract_balance_after: String(endContract) });
  const again = await refused({ withdraw: { passport_id: id } });
  check("P8 withdraw twice: refused", Boolean(again), { refused: again });

  const endBalance = BigInt((await client.getBalance(owner.address, NET.denom)).amount);
  const pass = checks.every((c) => c.ok);
  console.log(`\nPassport basics: ${pass ? "PASS" : "FAIL"} (${checks.filter((c) => c.ok).length}/${checks.length})`);
  console.log(`gas spent by the owner: ${startBalance - endBalance}${NET.denom}`);

  fs.mkdirSync(RUNS, { recursive: true });
  const file = path.join(RUNS, `basics-${new Date().toISOString().replace(/[:.]/g, "-")}.json`);
  const record = {
    run: "passport basics",
    result: pass ? "PASS" : "FAIL",
    chainId: NET.chainId,
    codeId: dep.codeId,
    contract: C,
    owner: owner.address,
    ownerDid: me.did,
    passportId: id,
    txs,
    checks,
    finishedAt: new Date().toISOString(),
  };
  fs.writeFileSync(file, JSON.stringify(record, null, 2) + "\n");
  console.log(`saved ${path.relative(process.cwd(), file)}`);
  if (!pass) process.exitCode = 1;
}

const commands = { address: cmdAddress, deploy: cmdDeploy, basics: cmdBasics };
const cmd = commands[process.argv[2]];
if (!cmd) {
  console.error(`usage: node passport.mjs <${Object.keys(commands).join("|")}>`);
  process.exit(64);
}
cmd().catch((e) => {
  console.error(`error: ${e.message ?? e}`);
  process.exit(1);
});
