#!/usr/bin/env node
// Arrhessa passport contract on ME testnet (Lane A).
//
//   node passport.mjs address   prints the addresses this script uses (never the words)
//   node passport.mjs deploy    stores and instantiates contracts/arrhessa-passport, saves deployment.json
//   node passport.mjs migrate   upgrades the contract in deployment.json in place to the new build: same
//                               address and passports, new code id; needs the wallet that deployed it
//   node passport.mjs basics    checks create, deposit, caps, payees, revoke and withdraw on the deployed
//                               contract and writes a run record to runs/ (takes about 11 minutes,
//                               because withdraw only opens 10 minutes after revoke)
//   node passport.mjs selftest  checks this script's IOU signing against spec/vectors.json
//   node passport.mjs scenarios runs all of spec/scenarios.json on testnet, one fresh contract each, and
//                               writes a run record with every tx hash to runs/ (about 25 minutes)
//   node passport.mjs cleanup   gives back the MEC a stopped scenarios run left: revokes and withdraws every
//                               passport of the deployed code that you own, then sweeps the scenario accounts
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
import { Secp256k1, sha256 } from "@cosmjs/crypto";
import { toHex, toUtf8 } from "@cosmjs/encoding";
import { MsgExecuteContract, MsgInstantiateContract } from "cosmjs-types/cosmwasm/wasm/v1/tx.js";
import { TxRaw } from "cosmjs-types/cosmos/tx/v1beta1/tx.js";
import { execFileSync } from "node:child_process";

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
    // proto-JSON leaves out default values, so a missing or empty kycLevel is KYC_LEVEL_NONE (0),
    // which is how the contract reads it too.
    const rawLevel = info.kycLevel ?? "";
    const level = typeof rawLevel === "number" ? rawLevel : KYC[String(rawLevel).trim() || "KYC_LEVEL_NONE"];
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
  if (fs.existsSync(DEPLOYMENT) && process.env.FORCE_DEPLOY !== "1") {
    throw new Error(
      "deployment.json already names a deployed contract, which Lane B uses. To ship a new build to it, run " +
        "`npm run migrate` (same address). To make a second, separate contract on purpose, set FORCE_DEPLOY=1.",
    );
  }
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

// The contract's cw2 record: { contract, version }.
async function contractVersion(client, contract) {
  const raw = await client.queryContractRaw(contract, toUtf8("contract_info"));
  return raw ? JSON.parse(Buffer.from(raw).toString("utf8")) : null;
}

async function cmdMigrate() {
  if (!fs.existsSync(DEPLOYMENT)) throw new Error("no deployment.json: there is no deployed contract to upgrade; run `npm run deploy`");
  if (!fs.existsSync(WASM)) throw new Error(`no ${path.relative(process.cwd(), WASM)}: run \`npm run build\` first`);
  const dep = JSON.parse(fs.readFileSync(DEPLOYMENT, "utf8"));
  await resolveNet();
  if (dep.chainId !== NET.chainId) throw new Error(`deployment.json is for ${dep.chainId}, this run is on ${NET.chainId}`);
  const { owner, client } = await signer();

  // Only the contract's admin can replace its code; stop early with a clear reason otherwise.
  const info = await client.getContract(dep.contract);
  if (info.admin !== owner.address) {
    throw new Error(`the contract's admin is ${info.admin || "nobody"}, not this wallet (${owner.address}): only the admin can upgrade it`);
  }
  const before = await contractVersion(client, dep.contract);
  const wasm = fs.readFileSync(WASM);
  const checksum = toHex(sha256(wasm));
  if (checksum === dep.wasmSha256) throw new Error("this build is the one already deployed: nothing to upgrade");
  console.log(`contract ${dep.contract}`);
  console.log(`  now code ${info.codeId}, ${before?.contract} ${before?.version}`);

  console.log(`storing ${wasm.length} bytes...`);
  const up = await client.upload(owner.address, wasm, "auto", "arrhessa passport");
  console.log(`  code id ${up.codeId}, tx ${up.transactionHash}`);
  const mig = await client.migrate(owner.address, dep.contract, up.codeId, {}, "auto");
  console.log(`  migrated, tx ${mig.transactionHash}`);

  const after = await client.getContract(dep.contract);
  const version = await contractVersion(client, dep.contract);
  if (after.codeId !== up.codeId) throw new Error(`the contract still runs code ${after.codeId}, not ${up.codeId}`);
  console.log(`  now code ${after.codeId}, ${version?.contract} ${version?.version} (same address)`);

  const record = {
    ...dep,
    codeId: up.codeId,
    storeTx: up.transactionHash,
    wasmSha256: up.checksum,
    contractVersion: version?.version,
    migrateTx: mig.transactionHash,
    migratedAt: new Date().toISOString(),
    previousCodeIds: [...(dep.previousCodeIds ?? []), dep.codeId],
    previousStoreTxs: [...(dep.previousStoreTxs ?? []), dep.storeTx],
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

// A dropped connection, a timeout or a gateway error: worth trying again. A contract refusing is not.
const TRANSIENT =
  /fetch failed|ECONNRESET|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|ENOTFOUND|EPIPE|UND_ERR|socket hang up|other side closed|network error|timed? ?out|Bad status on response: 5\d\d|status code 5\d\d/i;
const isTransient = (e) => TRANSIENT.test(`${e?.message ?? e} ${e?.cause?.code ?? ""} ${e?.cause?.message ?? ""}`);

async function retry(fn, what = "request") {
  for (let i = 1; ; i++) {
    try {
      return await fn();
    } catch (e) {
      if (!isTransient(e) || i >= 12) throw e;
      const wait = Math.min(30, 2 ** i);
      console.log(`\n  connection problem during ${what} (${String(e?.cause?.code ?? e?.message ?? e).slice(0, 80)}); trying again in ${wait}s`);
      await sleep(wait * 1000);
    }
  }
}

// Every read through this wrapper retries when the connection drops.
function retrying(client, names) {
  return new Proxy(client, {
    get(target, prop) {
      const v = target[prop];
      if (typeof v !== "function") return v;
      if (names && !names.includes(prop)) return v.bind(target);
      return (...args) => retry(() => v.apply(target, args), String(prop));
    },
  });
}

// Signs once, then broadcasts and waits for the tx by its hash. A connection drop at any point is
// safe: the same signed bytes are sent again, and a tx the chain already has is found by its hash,
// so nothing is ever sent twice.
async function sendTx(client, sender, msgs, fee) {
  const raw = await retry(() => client.sign(sender, msgs, fee, ""), "signing");
  const bytes = TxRaw.encode(raw).finish();
  const hash = toHex(sha256(bytes)).toUpperCase();
  const find = async () => {
    try {
      return await client.getTx(hash);
    } catch (e) {
      if (isTransient(e)) return null;
      throw e;
    }
  };
  let sent = false;
  const deadline = Date.now() + 240_000;
  while (Date.now() < deadline) {
    if (!sent) {
      try {
        await client.broadcastTxSync(bytes);
        sent = true;
      } catch (e) {
        if (/already in (the )?mempool|tx already exists in cache/i.test(String(e?.message))) sent = true;
        else if (!isTransient(e)) {
          const found = await find(); // an earlier attempt may have landed after all
          if (found) return { transactionHash: hash, code: found.code, height: found.height, events: found.events, rawLog: found.rawLog };
          throw e;
        } else console.log(`\n  connection problem sending ${hash.slice(0, 12)}…; trying again`);
      }
    }
    await sleep(3000);
    const found = await find();
    if (found) return { transactionHash: hash, code: found.code, height: found.height, events: found.events, rawLog: found.rawLog };
  }
  throw new Error(`tx ${hash} was not found on chain after 4 minutes; check it on the explorer before running again`);
}

// Gives back what scenario passports hold: revoke each, withdraw once the grace periods end, then
// sweep the scenario accounts back to the owner. Each item is { name, contract }; every passport
// the owner holds in that contract is handled (ids count up from 1 until one isn't found).
async function returnFunds({ items, ada, sweep, broadcast, reader, balance, gasPrice, log }) {
  const left = [];
  for (const contract of items) {
    for (let n = 1; n <= MAX_CLEANUP_IDS; n++) {
      const pid = String(n);
      let p;
      try {
        p = await reader.queryContractSmart(contract.contract, { passport: { passport_id: pid } });
      } catch {
        break; // no passport with this id, so none after it either
      }
      if (p.owner !== ada || p.withdrawn || BigInt(p.budget_remaining) + BigInt(p.bond) === 0n) continue;
      const it = { ...contract, id: pid, name: n === 1 ? contract.name : `${contract.name} passport ${pid}` };
      if (p.status !== "revoked") {
        try {
          const { tx } = await broadcast(ada, [executeMsgOf(ada, it.contract, { revoke: { passport_id: pid } })]);
          log.push({ scenario: it.name, contract: it.contract, revokeTx: tx.transactionHash });
        } catch (e) {
          // A frozen passport that was revoked earlier still shows as frozen: that one is fine.
          if (!/passport is revoked/.test(String(e.message))) {
            log.push({ scenario: it.name, contract: it.contract, error: `revoke: ${String(e.message).slice(0, 200)}` });
            console.log(`  could not revoke ${it.name}: ${String(e.message).slice(0, 200)}`);
            continue;
          }
        }
      }
      left.push(it);
    }
  }
  if (left.length) console.log(`${left.length} passports hold MEC; withdraw opens 10 minutes after each revoke (and freeze)`);
  for (let tries = 0; left.length && tries < 160; tries++) {
    for (const it of [...left]) {
      try {
        const { tx } = await broadcast(ada, [executeMsgOf(ada, it.contract, { withdraw: { passport_id: it.id } })]);
        log.push({ scenario: it.name, contract: it.contract, withdrawTx: tx.transactionHash });
        console.log(`  withdrew ${it.name} ${tx.transactionHash}`);
        left.splice(left.indexOf(it), 1);
      } catch (e) {
        if (!/withdraw opens/.test(String(e.message))) {
          log.push({ scenario: it.name, contract: it.contract, error: String(e.message).slice(0, 200) });
          console.log(`  could not withdraw ${it.name}: ${String(e.message).slice(0, 200)}`);
          left.splice(left.indexOf(it), 1);
        }
      }
    }
    if (left.length) {
      process.stdout.write(`  ${left.length} passports still in their grace period   \r`);
      await sleep(15_000);
    }
  }
  // A bank send needs about 100000 gas; the fee follows GAS_PRICE like every other tx.
  let feeAmount = BigInt(Math.ceil(SWEEP_GAS * gasPrice.amount.toFloatApproximation()));
  if (feeAmount < MIN_FEE) feeAmount = MIN_FEE;
  const sweepFee = { gas: String(SWEEP_GAS), amount: [{ denom: NET.denom, amount: feeAmount.toString() }] };
  for (const { name, address } of sweep) {
    const bal = await balance(address);
    if (bal <= feeAmount) continue;
    const amount = (bal - feeAmount).toString();
    try {
      const { tx } = await broadcast(address, [{ typeUrl: "/cosmos.bank.v1beta1.MsgSend", value: { fromAddress: address, toAddress: ada, amount: [{ denom: NET.denom, amount }] } }], sweepFee);
      log.push({ swept: name, amount, tx: tx.transactionHash });
    } catch (e) {
      log.push({ sweep_failed: name, error: String(e.message).slice(0, 200) });
    }
  }
}

const executeMsgOf = (sender, contract, msg, funds) => ({
  typeUrl: "/cosmwasm.wasm.v1.MsgExecuteContract",
  value: MsgExecuteContract.fromPartial({ sender, contract, msg: toUtf8(JSON.stringify(msg)), funds: funds ? [{ denom: NET.denom, amount: funds }] : [] }),
});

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
  // A refusal counts only when the error is the contract's own, with the text it should give.
  // Anything else (a dropped connection, an out-of-gas, another error) stops the run instead of
  // passing as "refused".
  const refused = async (msg, expected) => {
    try {
      await client.execute(owner.address, C, msg, "auto");
      return null;
    } catch (e) {
      const text = String(e.message ?? e);
      if (!text.includes(expected)) throw new Error(`expected the contract to refuse with "${expected}", got: ${text.slice(0, 300)}`);
      return text.slice(0, 300);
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
    eventsOf(created, "wasm-passport_created")[0]?.passport_id === id, { tx: created.transactionHash, passport: p, rest_me_id: me });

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
  const badCaps = await refused({ set_caps: { passport_id: id, per_call_cap: "3", daily_cap: "2" } }, "daily_cap must be at least per_call_cap");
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
  const early = await refused({ withdraw: { passport_id: id } }, "not revoked");
  const rv = await exec("revoke", { revoke: { passport_id: id } });
  const opensAfter = Number(eventsOf(rv, "wasm")[0]?.withdraw_after);
  const inGrace = await refused({ withdraw: { passport_id: id } }, "withdraw opens at");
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
  // What this withdraw moved from the contract to the owner. The contract's own balance can't be
  // compared: others may use the deployed contract while this runs.
  const returned = eventsOf(w, "transfer")
    .filter((t) => t.sender === C && t.recipient === owner.address)
    .reduce((sum, t) => sum + BigInt(String(t.amount).replace(NET.denom, "")), 0n);
  const owed = BigInt(plus(AMOUNTS.budget)) + BigInt(plus(AMOUNTS.bond));
  check("P7 withdraw: remaining budget and bond go back to the owner",
    ev.budget === plus(AMOUNTS.budget) && ev.bond === plus(AMOUNTS.bond) && p.budget_remaining === "0" && p.bond === "0" && returned === owed,
    { tx: w.transactionHash, event: ev, returned_to_owner: returned.toString(), expected: owed.toString() });
  const again = await refused({ withdraw: { passport_id: id } }, "already withdrawn");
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

// ---------------- spec scenarios on testnet ----------------
//
// `scenarios` runs every scenario of spec/scenarios.json on ME testnet, each against its own fresh
// contract instantiated from the code in deployment.json, and checks every step's events, every
// expected error and the final passport, wallets and contract balance. Then it revokes and
// withdraws what is left and sends the payees' MEC back to the owner.
//
// Who is who: ada is the owner (#0, the account with the ME ID). Each scenario gets its own
// summarise, translate, stranger and reporter accounts (#10 and up), funded with a little MEC for
// gas, so wallet checks don't mix between scenarios. The agent is the spec's public test key: it
// only signs IOUs and never holds funds.
//
// Steps of different scenarios are interleaved, one transaction at a time, so the 10-minute
// waits overlap. A step the scenario expects to fail is simulated, not broadcast: it costs no
// gas and changes nothing, and its error is recorded.

const SCENARIO_ACCOUNT_BASE = 10;
const GRACE = 600; // the contract's grace period after revoke or freeze, in seconds
const MAX_CLEANUP_IDS = 50; // passports per contract that cleanup looks at
const SWEEP_GAS = 150_000;
// The scenarios must finish inside one UTC day; the recorded SCALE=10 run took 58 minutes.
const MIDNIGHT_GUARD_MINUTES = 90;
const MIN_FEE = 10_000n;
const GAS_PER_SENDER_TX = 100_000n; // umec of gas money per transaction a scenario account sends
const AMOUNT_KEYS = new Set([
  "funds", "budget", "bond", "per_call_cap", "daily_cap", "allowance", "cumulative_amount", "paid",
  "budget_remaining", "amount", "bond_remaining", "spent_today", "contract_balance",
]);

function specFile(envName, rel) {
  const fromEnv = process.env[envName];
  if (fromEnv) return JSON.parse(fs.readFileSync(fromEnv, "utf8"));
  const local = path.join(ROOT, rel);
  if (fs.existsSync(local)) return JSON.parse(fs.readFileSync(local, "utf8"));
  try {
    execFileSync("git", ["fetch", "-q", "origin", "spec"], { cwd: ROOT, stdio: "ignore" });
  } catch {
    // offline: try what we have
  }
  try {
    return JSON.parse(execFileSync("git", ["show", `origin/spec:${rel}`], { cwd: ROOT, encoding: "utf8", maxBuffer: 1 << 24 }));
  } catch {
    throw new Error(`can't find ${rel}: merge the spec branch, or set ${envName} to a copy`);
  }
}

// spec/iou.md: the bytes the agent signs.
function iouBytes({ chainId, contract, passportId, payee, cumulative, seq }) {
  const str = (s) => {
    const b = Buffer.from(s, "utf8");
    if (b.length > 0xffff) throw new Error("IOU string too long");
    const len = Buffer.alloc(2);
    len.writeUInt16BE(b.length);
    return Buffer.concat([len, b]);
  };
  const u = (v, bytes) => {
    if (!/^\d+$/.test(String(v))) throw new Error(`IOU number ${v} is not a whole number`);
    const n = BigInt(v);
    if (n >= 1n << BigInt(8 * bytes)) throw new Error(`IOU number ${v} does not fit in ${bytes} bytes`);
    return Buffer.from(n.toString(16).padStart(bytes * 2, "0"), "hex");
  };
  return Buffer.concat([Buffer.from("ARRHESSA-IOU-v1"), str(chainId), str(contract), u(passportId, 8), str(payee), u(cumulative, 16), u(seq, 8)]);
}

async function signIou(privkey, fields) {
  const sig = await Secp256k1.createSignature(sha256(iouBytes(fields)), privkey);
  return Buffer.concat([sig.r(32), sig.s(32)]); // CosmJS signs low-S
}

// Checks this script's IOU signing against spec/vectors.json before anything touches the chain.
async function iouSelftest() {
  const vectors = specFile("ARRHESSA_VECTORS", "spec/vectors.json");
  let n = 0;
  for (const c of vectors.cases.filter((c) => c.valid && c.signature_hex)) {
    const i = c.inputs;
    const fields = { chainId: i.chain_id, contract: i.contract, passportId: i.passport_id, payee: i.payee, cumulative: i.cumulative_amount, seq: i.seq };
    if (iouBytes(fields).toString("hex") !== c.encoded_hex) throw new Error(`IOU encoding differs from spec vector ${c.name}`);
    const sig = await signIou(Buffer.from(c.test_private_key_hex, "hex"), fields);
    if (sig.toString("hex") !== c.signature_hex) throw new Error(`IOU signature differs from spec vector ${c.name}`);
    n++;
  }
  if (n === 0) throw new Error("spec/vectors.json has no valid cases with a signature");
  return n;
}

async function cmdSelftest() {
  console.log(`IOU signing matches ${await iouSelftest()} spec vectors`);
}

/** Divides every amount in a scenario by `scale`, refusing any that don't divide exactly. */
function scaled(v, scale, key = "") {
  if (scale === 1n) return v;
  if (Array.isArray(v)) return v.map((x) => scaled(x, scale, key));
  // Every value inside "wallets" and "initial_wallets" is an amount, whatever its key.
  const inner = (k) => (key === "wallet" || k === "wallets" || k === "initial_wallets" ? "wallet" : k);
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, scaled(x, scale, inner(k))]));
  if (typeof v === "string" && (AMOUNT_KEYS.has(key) || key === "wallet") && /^\d+$/.test(v)) {
    if (BigInt(v) % scale !== 0n) throw new Error(`amount ${v} (${key}) doesn't divide by SCALE=${scale}`);
    return (BigInt(v) / scale).toString();
  }
  return v;
}

function customEvents(tx) {
  return tx.events
    .filter((e) => e.type.startsWith("wasm-"))
    .map((e) => ({
      type: e.type.slice(5),
      attributes: Object.fromEntries(e.attributes.filter((a) => a.key !== "_contract_address" && a.key !== "msg_index").map((a) => [a.key, a.value])),
    }));
}

const sameEvents = (a, b) => JSON.stringify(a.map(sortAttrs)) === JSON.stringify(b.map(sortAttrs));
const sortAttrs = (e) => ({ type: e.type, attributes: Object.fromEntries(Object.entries(e.attributes).sort(([x], [y]) => (x < y ? -1 : 1))) });

async function cmdScenarios() {
  if (!fs.existsSync(DEPLOYMENT)) throw new Error("no deployment.json: run `npm run build` and `npm run deploy` first");
  const dep = JSON.parse(fs.readFileSync(DEPLOYMENT, "utf8"));
  const scale = BigInt(process.env.SCALE || "1");
  const only = process.env.ONLY ? new Set(process.env.ONLY.split(",")) : null;
  const file = specFile("ARRHESSA_SCENARIOS", "spec/scenarios.json");
  // The owner DID the spec writes in its expected events; on testnet it is the wallet's real ME ID.
  const specDid = file.config.owner_did;
  const scenarios = file.scenarios.filter((s) => !only || only.has(s.name)).map((s) => scaled(s, scale));
  if (scenarios.length === 0) throw new Error(`no scenario matches ONLY=${process.env.ONLY}`);
  const agentKey = Buffer.from(file.test_agent_private_key_hex, "hex");
  const agentPubkey = (await Secp256k1.makeKeypair(agentKey)).pubkey;
  const agentPubkeyB64 = b64(Secp256k1.compressPubkey(agentPubkey));
  console.log(`IOU signing matches ${await iouSelftest()} spec vectors`);

  await resolveNet();
  const gasPrice = GasPrice.fromString(NET.gasPrice);
  const hdPaths = [0];
  scenarios.forEach((_, k) => [0, 1, 2, 3].forEach((j) => hdPaths.push(SCENARIO_ACCOUNT_BASE + 4 * k + j)));
  const wallet = await DirectSecp256k1HdWallet.fromMnemonic(readMnemonic(), { prefix: NET.prefix, hdPaths: hdPaths.map((i) => makeCosmoshubPath(i)) });
  const accs = await wallet.getAccounts();
  const ada = accs[0].address;
  const client = await retry(() => SigningCosmWasmClient.connectWithSigner(NET.rpc, wallet), "connecting");
  const reader = retrying(await retry(() => CosmWasmClient.connect(NET.rpc), "connecting"));
  const balance = async (a) => BigInt((await reader.getBalance(a, NET.denom)).amount);
  if (file.config?.chain_id && file.config.chain_id !== NET.chainId) {
    console.log(`note: the scenarios name ${file.config.chain_id}; running on ${NET.chainId}`);
  }

  const me = await retry(() => restMeId(ada), "ME ID lookup");
  if (!me.found) throw new Error("the owner wallet has no ME ID: get one from the faucet's Testnet ME ID tab first");

  // The daily cap counts per UTC day, so the run must not cross midnight UTC.
  const startTime = await blockTime(reader);
  const toMidnight = 86_400 - (startTime % 86_400);
  if (toMidnight < MIDNIGHT_GUARD_MINUTES * 60) {
    throw new Error(`it is ${Math.floor(toMidnight / 60)} minutes to midnight UTC on chain; the daily caps need the run inside one UTC day. Start after 00:00 UTC.`);
  }

  // Every transaction gets an explicit fee: the gas the chain simulates, with headroom.
  const feeFor = (gas) => {
    const g = BigInt(Math.ceil(gas * 1.4));
    let amount = BigInt(Math.ceil(Number(g) * gasPrice.amount.toFloatApproximation()));
    if (amount < MIN_FEE) amount = MIN_FEE;
    return { gas: g.toString(), amount: [{ denom: NET.denom, amount: amount.toString() }] };
  };
  const feesPaid = new Map();
  // Money the chain itself pays our accounts inside a tx (a transfer event with no sender, or one
  // from an address that is neither a scenario contract nor one of our accounts). It is not part of
  // the scenarios, so the balance checks report it apart instead of counting it as the contract's.
  const chainCredit = new Map();
  const ours = new Set(accs.map((a) => a.address));
  const known = new Set(ours); // our accounts and, once made, the scenario contracts
  const creditsIn = (tx) => {
    for (const e of tx.events ?? []) {
      if (e.type !== "transfer") continue;
      const a = Object.fromEntries(e.attributes.map((x) => [x.key, x.value]));
      if (!ours.has(a.recipient) || (a.sender && known.has(a.sender))) continue;
      const umec = String(a.amount ?? "").split(",").map((c) => c.trim().match(new RegExp(`^(\\d+)${NET.denom}$`))).filter(Boolean);
      for (const m of umec) chainCredit.set(a.recipient, (chainCredit.get(a.recipient) ?? 0n) + BigInt(m[1]));
    }
  };
  const executeMsg = executeMsgOf;
  const simulate = async (sender, msgs) => retry(() => client.simulate(sender, msgs, ""), "simulate");
  const broadcast = async (sender, msgs, fixedFee) => {
    const fee = fixedFee ?? feeFor(await simulate(sender, msgs));
    const tx = await sendTx(client, sender, msgs, fee);
    feesPaid.set(sender, (feesPaid.get(sender) ?? 0n) + BigInt(fee.amount[0].amount));
    if (tx.code === 0) creditsIn(tx);
    if (tx.code !== 0) throw new Error(`tx ${tx.transactionHash} failed: ${tx.rawLog}`);
    const t = Math.floor(new Date((await reader.getBlock(tx.height)).header.time).getTime() / 1000);
    return { tx, time: t };
  };

  // Plan the run.
  const runs = scenarios.map((s, k) => {
    const names = { ada, summarise: accs[1 + 4 * k].address, translate: accs[2 + 4 * k].address, stranger: accs[3 + 4 * k].address, reporter: accs[4 + 4 * k].address };
    let v = 0;
    let graceStarted = false;
    const steps = s.steps.map((st) => {
      if (st.execute?.msg?.revoke || (st.expect_events ?? []).some((e) => e.type === "frozen" || e.type === "wasm-frozen")) graceStarted = true;
      if (st.advance_seconds !== undefined) {
        // The runner can only wait for real time to pass a grace period that started earlier in
        // the scenario; any other jump in time (a new UTC day, say) it can't make on a live chain.
        if (!graceStarted) throw new Error(`scenario ${s.name} skips ${st.advance_seconds}s with no revoke or freeze before it; this runner can't do that on a live chain`);
        v += st.advance_seconds;
        return null;
      }
      return { ...st, v };
    }).filter(Boolean);
    return { s, k, names, steps, next: 0, done: [], log: [], failures: [], contract: null, before: {}, ok: null };
  });
  const needAda = runs.reduce((sum, r) => sum + r.steps.filter((st) => !st.expect_error && st.execute.sender === "ada").reduce((a, st) => a + BigInt(st.execute.funds ?? "0"), 0n), 0n);
  const gasMoney = new Map();
  for (const r of runs) {
    for (const st of r.steps) {
      const who = st.execute.sender;
      if (who === "ada") continue;
      const a = r.names[who];
      gasMoney.set(a, (gasMoney.get(a) ?? GAS_PER_SENDER_TX) + (st.expect_error ? 0n : GAS_PER_SENDER_TX));
    }
  }
  const gasTotal = [...gasMoney.values()].reduce((a, b) => a + b, 0n);
  const adaStart = await balance(ada);
  const mec = (u) => `${(Number(u) / 1e8).toFixed(4)} MEC`;
  console.log(`chain ${NET.chainId}, code ${dep.codeId}, owner ${ada} (ME ID ${me.did})`);
  console.log(`${runs.length} scenarios${scale === 1n ? "" : `, amounts divided by ${scale}`}`);
  console.log(`owner balance ${mec(adaStart)}; the run locks up to ${mec(needAda)} in passports and sends ${mec(gasTotal)} of gas money to scenario accounts (both come back at the end)`);
  if (adaStart < needAda + gasTotal + 5_000_000n) {
    throw new Error(`not enough MEC: get more from the faucet, or run with SCALE=10 (or 100) to divide every amount`);
  }

  // Fund the scenario accounts' gas in one transaction.
  if (gasMoney.size) {
    const sends = [...gasMoney].map(([to, amount]) => ({
      typeUrl: "/cosmos.bank.v1beta1.MsgSend",
      value: { fromAddress: ada, toAddress: to, amount: [{ denom: NET.denom, amount: amount.toString() }] },
    }));
    const { tx } = await broadcast(ada, sends);
    console.log(`funded ${gasMoney.size} scenario accounts for gas, tx ${tx.transactionHash}`);
  }

  // The run record is saved after every transaction, so a stopped run still keeps its tx hashes.
  fs.mkdirSync(RUNS, { recursive: true });
  const out = path.join(RUNS, `scenarios-${new Date().toISOString().replace(/[:.]/g, "-")}.json`);
  const record = {
    run: "spec scenarios",
    result: "RUNNING",
    chainId: NET.chainId,
    codeId: dep.codeId,
    wasmSha256: dep.wasmSha256,
    owner: ada,
    ownerDid: me.did,
    scale: scale.toString(),
    agentPubkey: agentPubkeyB64,
    startedAt: new Date().toISOString(),
  };
  const save = () => {
    record.scenarios = runs.map((r) => ({ name: r.s.name, result: r.ok === true ? "PASS" : r.final ? "FAIL" : "NOT FINISHED", contract: r.contract, instantiateTx: r.instantiateTx, accounts: r.names, steps: r.log, final: r.final, failures: r.failures }));
    fs.writeFileSync(out, JSON.stringify(record, null, 2) + "\n");
  };

  // A fresh contract per scenario.
  for (const r of runs) {
    const inst = {
      typeUrl: "/cosmwasm.wasm.v1.MsgInstantiateContract",
      value: MsgInstantiateContract.fromPartial({ sender: ada, admin: ada, codeId: BigInt(dep.codeId), label: `arrhessa scenario ${r.s.name}`, msg: toUtf8(JSON.stringify({ denom: NET.denom, min_kyc_level: null })), funds: [] }),
    };
    const { tx } = await broadcast(ada, [inst]);
    r.contract = tx.events.find((e) => e.type === "instantiate")?.attributes.find((a) => a.key === "_contract_address")?.value;
    if (!r.contract) throw new Error(`no contract address in ${tx.transactionHash}`);
    known.add(r.contract);
    r.instantiateTx = tx.transactionHash;
    for (const [n, a] of Object.entries(r.names)) if (n !== "ada") r.before[n] = await balance(a);
    r.feesBefore = new Map(Object.entries(r.names).map(([n, a]) => [n, feesPaid.get(a) ?? 0n]));
    r.creditBefore = new Map(Object.entries(r.names).map(([n, a]) => [n, chainCredit.get(a) ?? 0n]));
    console.log(`${r.s.name}: contract ${r.contract}`);
    save();
  }

  // `time` is the step's block time, for "$block_time+N" in expected events.
  const subst = (r, v, time, key = "") => {
    if (v === "$agent_pubkey") return agentPubkeyB64;
    if (v === specDid) return me.did;
    // The spec's owner has config.owner_kyc_level; on testnet it is the wallet's real ME ID level.
    if (key === "kyc_level" && v === file.config.owner_kyc_level && me.kyc_level !== null) return String(me.kyc_level);
    if (typeof v === "string" && v.startsWith("$block_time")) {
      const m = v.match(/^\$block_time(?:\+(\d+))?$/);
      if (!m || time === undefined) throw new Error(`can't fill in ${v}`);
      return String(time + Number(m[1] ?? 0));
    }
    if (typeof v === "string") return r.names[v] ?? v;
    if (Array.isArray(v)) return v.map((x) => subst(r, x, time, key));
    if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, subst(r, x, time, k)]));
    return v;
  };
  const signed = async (r, iou) => ({
    ...iou,
    signature: b64(await signIou(agentKey, { chainId: NET.chainId, contract: r.contract, passportId: iou.passport_id, payee: iou.payee, cumulative: iou.cumulative_amount, seq: iou.seq })),
  });

  // Only a revoke or a freeze starts a grace period. When a step may run: for every grace start
  // of its scenario more than 600 virtual seconds back, more than 600 real seconds must have
  // passed too. Returns the block time to wait for.
  const graces = (r) => r.done.filter((d) => d.grace);
  const readyAt = (r, st) => Math.max(0, ...graces(r).filter((d) => st.v - d.v > GRACE).map((d) => d.time + GRACE + 1));
  // And no grace start within 600 virtual seconds may be more than 600 real seconds back.
  const tooLate = (r, st, now) => graces(r).some((d) => st.v - d.v <= GRACE && now > d.time + GRACE);

  const runStep = async (r, st, now) => {
    const n = r.next + 1;
    const label = `${r.s.name} step ${n}`;
    const sender = r.names[st.execute.sender];
    let msg = subst(r, st.execute.msg);
    if (msg.settle) msg = { settle: { iou: await signed(r, msg.settle.iou) } };
    if (msg.report_equivocation) {
      msg = { report_equivocation: { first: await signed(r, msg.report_equivocation.first), second: await signed(r, msg.report_equivocation.second) } };
    }
    const kind = Object.keys(msg)[0];
    const entry = { step: n, sender: st.execute.sender, msg: kind };
    if (tooLate(r, st, now)) {
      r.failures.push(`${label}: the chain took too long, so a grace period ended before this step; rerun this scenario with ONLY=${r.s.name}`);
    }
    if (st.expect_error) {
      try {
        await simulate(sender, [executeMsg(sender, r.contract, msg, st.execute.funds)]);
        r.failures.push(`${label} (${kind}): expected an error, but it would succeed`);
        entry.result = "FAIL: no error";
      } catch (e) {
        const text = String(e.message ?? e);
        // Only the contract refusing counts; a network or account error proves nothing.
        const why = text.match(/message index: \d+: (.*?): execute wasm contract failed/s);
        if (why) {
          entry.result = "refused as expected";
          entry.error = why[1].slice(0, 200);
        } else {
          r.failures.push(`${label} (${kind}): could not check the expected error: ${text.slice(0, 200)}`);
          entry.result = "FAIL: unexpected error";
        }
      }
      r.done.push({ v: st.v, time: now });
    } else {
      try {
        const { tx, time } = await broadcast(sender, [executeMsg(sender, r.contract, msg, st.execute.funds)]);
        const got = customEvents(tx);
        const want = subst(r, st.expect_events ?? [], time);
        entry.tx = tx.transactionHash;
        entry.events = got;
        if (!sameEvents(got, want)) {
          r.failures.push(`${label} (${kind}): events differ\n    got  ${JSON.stringify(got)}\n    want ${JSON.stringify(want)}`);
          entry.result = "FAIL: events differ";
        } else entry.result = "ok";
        if (kind === "create_passport") {
          const id = tx.events.find((e) => e.type === "wasm")?.attributes.find((a) => a.key === "passport_id")?.value;
          if (id !== "1") r.failures.push(`${label}: passport id ${id}, the scenarios need 1`);
        }
        r.done.push({ v: st.v, time, grace: kind === "revoke" || got.some((e) => e.type === "frozen") });
      } catch (e) {
        r.failures.push(`${label} (${kind}): failed: ${String(e.message ?? e).slice(0, 300)}`);
        entry.result = "FAIL: error";
        r.done.push({ v: st.v, time: now });
      }
    }
    r.log.push(entry);
    console.log(`${entry.result === "ok" || entry.result === "refused as expected" ? "ok  " : "FAIL"}  ${label}: ${st.execute.sender} ${kind}${entry.tx ? ` ${entry.tx}` : ""}${entry.error ? ` (${entry.error})` : ""}`);
    r.next++;
    save();
  };

  // Interleave the scenarios, one transaction at a time.
  try {
  for (;;) {
    const pending = runs.filter((r) => r.next < r.steps.length);
    if (pending.length === 0) break;
    const now = await blockTime(reader);
    const ready = pending.find((r) => readyAt(r, r.steps[r.next]) <= now);
    if (ready) {
      await runStep(ready, ready.steps[ready.next], now);
      continue;
    }
    const wake = Math.min(...pending.map((r) => readyAt(r, r.steps[r.next])));
    process.stdout.write(`  waiting for a grace period to end: ${wake - now}s left   \r`);
    await sleep(Math.min(15_000, Math.max(3_000, (wake - now) * 1000)));
  }
  } catch (e) {
    record.result = "STOPPED";
    record.error = String(e.message ?? e).slice(0, 500);
    save();
    console.log(`\nthe run stopped: ${record.error}\nsaved ${path.relative(process.cwd(), out)}`);
    console.log("To get back the MEC this run's passports hold, run: npm run cleanup");
    throw e;
  }

  // Final checks, per scenario.
  for (const r of runs) {
    const fin = subst(r, r.s.expect_final);
    const p = await reader.queryContractSmart(r.contract, { passport: { passport_id: "1" } });
    const got = { status: p.status, budget_remaining: p.budget_remaining, bond: p.bond, spent_today: p.spent_today, strikes: p.strikes };
    if (JSON.stringify(got) !== JSON.stringify(fin.passport)) r.failures.push(`${r.s.name}: final passport\n    got  ${JSON.stringify(got)}\n    want ${JSON.stringify(fin.passport)}`);
    const wallets = {};
    for (const [n, want] of Object.entries(fin.wallets)) {
      if (n === "ada") continue; // shared by every scenario: checked once for the whole run below
      const a = r.names[n];
      const fees = (feesPaid.get(a) ?? 0n) - r.feesBefore.get(n);
      const credit = (chainCredit.get(a) ?? 0n) - r.creditBefore.get(n);
      const delta = (await balance(a)) - r.before[n] + fees - credit;
      const expected = BigInt(want) - BigInt(r.s.initial_wallets[n] ?? "0");
      wallets[n] = { change: delta.toString(), expected: expected.toString(), ...(credit ? { chainCredit: credit.toString() } : {}) };
      if (delta !== expected) r.failures.push(`${r.s.name}: ${n} received ${delta}, want ${expected}`);
    }
    const held = await balance(r.contract);
    if (held.toString() !== fin.contract_balance) r.failures.push(`${r.s.name}: contract holds ${held}, want ${fin.contract_balance}`);
    r.final = { passport: got, wallets, contract_balance: held.toString() };
    r.ok = r.failures.length === 0;
  }

  // The owner is shared, so its balance is checked for the run as a whole: what the scenarios
  // say ada pays in and gets back, plus the fees and gas money this script paid.
  const adaExpected = runs.reduce((sum, r) => sum + BigInt(r.s.expect_final.wallets.ada) - BigInt(r.s.initial_wallets.ada ?? "0"), 0n);
  const adaCredit = chainCredit.get(ada) ?? 0n;
  const adaChange = (await balance(ada)) - adaStart + (feesPaid.get(ada) ?? 0n) + gasTotal - adaCredit;
  const adaOk = adaChange === adaExpected;

  const passed = runs.filter((r) => r.ok).length;
  console.log("");
  for (const r of runs) console.log(`${r.ok ? "PASS" : "FAIL"}  ${r.s.name}${r.ok ? "" : "\n  " + r.failures.join("\n  ")}`);
  console.log(`${adaOk ? "PASS" : "FAIL"}  owner balance over the run: changed by ${adaChange} before fees, want ${adaExpected}`);
  if (adaCredit) console.log(`      (not counted: the chain itself paid the owner ${adaCredit} ${NET.denom} during the run, outside the contracts)`);
  const pass = passed === runs.length && adaOk;
  console.log(`\nSpec scenarios on ${NET.chainId}: ${pass ? "PASS" : "FAIL"} (${passed}/${runs.length})`);

  record.result = pass ? "PASS" : "FAIL";
  record.ownerBalanceCheck = { change: adaChange.toString(), expected: adaExpected.toString(), ok: adaOk, chainCredit: adaCredit.toString() };
  record.finishedAt = new Date().toISOString();
  save();
  console.log(`saved ${path.relative(process.cwd(), out)}`);
  if (!pass) process.exitCode = 1;

  // Give the MEC back.
  console.log("\ncleaning up: revoking and withdrawing what is left (one more 10-minute wait)...");
  record.cleanup = [];
  await returnFunds({
    items: runs.map((r) => ({ name: r.s.name, contract: r.contract })),
    ada,
    sweep: runs.flatMap((r) => ["summarise", "translate", "stranger", "reporter"].map((n) => ({ name: `${r.s.name} ${n}`, address: r.names[n] }))),
    broadcast,
    reader,
    balance,
    gasPrice,
    log: record.cleanup,
  });
  save();
  console.log(`cleanup done; owner balance now ${mec(await balance(ada))}`);
}

// After a stopped run: find every contract of the deployed code, give back what the passports you
// own still hold, and sweep the scenario accounts (#10 onwards) back to the owner. Safe to run twice.
async function cmdCleanup() {
  if (!fs.existsSync(DEPLOYMENT)) throw new Error("no deployment.json: nothing to clean up");
  const dep = JSON.parse(fs.readFileSync(DEPLOYMENT, "utf8"));
  await resolveNet();
  const gasPrice = GasPrice.fromString(NET.gasPrice);
  let count = 9;
  try {
    count = specFile("ARRHESSA_SCENARIOS", "spec/scenarios.json").scenarios.length;
  } catch {
    // keep 9
  }
  const hdPaths = [0];
  for (let i = 0; i < 4 * count; i++) hdPaths.push(SCENARIO_ACCOUNT_BASE + i);
  const wallet = await DirectSecp256k1HdWallet.fromMnemonic(readMnemonic(), { prefix: NET.prefix, hdPaths: hdPaths.map((i) => makeCosmoshubPath(i)) });
  const accs = await wallet.getAccounts();
  const ada = accs[0].address;
  const client = await retry(() => SigningCosmWasmClient.connectWithSigner(NET.rpc, wallet), "connecting");
  const reader = retrying(await retry(() => CosmWasmClient.connect(NET.rpc), "connecting"));
  const balance = async (a) => BigInt((await reader.getBalance(a, NET.denom)).amount);
  const broadcast = async (sender, msgs, fixedFee) => {
    let fee = fixedFee;
    if (!fee) {
      const gas = BigInt(Math.ceil((await retry(() => client.simulate(sender, msgs, ""), "simulate")) * 1.4));
      let amount = BigInt(Math.ceil(Number(gas) * gasPrice.amount.toFloatApproximation()));
      if (amount < MIN_FEE) amount = MIN_FEE;
      fee = { gas: gas.toString(), amount: [{ denom: NET.denom, amount: amount.toString() }] };
    }
    const tx = await sendTx(client, sender, msgs, fee);
    if (tx.code !== 0) throw new Error(`tx ${tx.transactionHash} failed: ${tx.rawLog}`);
    return { tx };
  };
  const mec = (u) => `${(Number(u) / 1e8).toFixed(4)} MEC`;
  const start = await balance(ada);
  // Scenario contracts of the deployed code and of every code it was upgraded from. The deployed
  // contract itself is left alone: its passports are real ones that Lane B's demo uses.
  const codeIds = [...new Set([dep.codeId, ...(dep.previousCodeIds ?? [])])];
  const contracts = [];
  for (const codeId of codeIds) {
    const found = (await reader.getContracts(codeId)).filter((c) => c !== dep.contract);
    console.log(`code ${codeId}: ${found.length} scenario contracts`);
    contracts.push(...found);
  }
  console.log(`owner ${ada} has ${mec(start)}; skipping the deployed contract ${dep.contract}`);
  const log = [];
  await returnFunds({
    items: contracts.map((c, i) => ({ name: `contract ${i + 1}`, contract: c })),
    ada,
    sweep: accs.slice(1).map((a, i) => ({ name: `account #${SCENARIO_ACCOUNT_BASE + i}`, address: a.address })),
    broadcast,
    reader,
    balance,
    gasPrice,
    log,
  });
  const end = await balance(ada);
  fs.mkdirSync(RUNS, { recursive: true });
  const out = path.join(RUNS, `cleanup-${new Date().toISOString().replace(/[:.]/g, "-")}.json`);
  fs.writeFileSync(out, JSON.stringify({ run: "cleanup", chainId: NET.chainId, codeIds, owner: ada, before: start.toString(), after: end.toString(), log }, null, 2) + "\n");
  const failed = log.filter((l) => l.error || l.sweep_failed).length;
  console.log(`\ncleanup ${failed ? `done with ${failed} problems (see the record)` : "done"}: owner balance ${mec(start)} -> ${mec(end)}`);
  console.log(`saved ${path.relative(process.cwd(), out)}`);
  if (failed) process.exitCode = 1;
}

const commands = { address: cmdAddress, deploy: cmdDeploy, migrate: cmdMigrate, basics: cmdBasics, selftest: cmdSelftest, scenarios: cmdScenarios, cleanup: cmdCleanup };
const cmd = commands[process.argv[2]];
if (!cmd) {
  console.error(`usage: node passport.mjs <${Object.keys(commands).join("|")}>`);
  process.exit(64);
}
cmd().catch((e) => {
  console.error(`error: ${e.message ?? e}`);
  process.exit(1);
});
