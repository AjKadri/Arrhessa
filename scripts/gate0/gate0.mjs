#!/usr/bin/env node
// Gate 0 (Lane A, task A1): can a CosmWasm contract on ME Hub read an owner's ME ID and KYC level
// through the x/did Stargate query `/metaearth.did.Query/Did`?
//
//   node gate0.mjs chain     read-only: chain id, bech32 prefix, denom, wasm upload rule, and the
//                            REST ME ID of GATE0_ADDRESS (or your wallet) — no key needed
//   node gate0.mjs address   prints the address of your key file (never the words)
//   node gate0.mjs deploy    stores and instantiates contracts/gate0-did-probe on the chain
//   node gate0.mjs run       runs the gate against the deployed probe and writes a run record
//
// Config comes from the repo's .env (CHAIN_ID, RPC_URL, REST_URL, DENOM, BECH32_PREFIX), falling
// back to the testnet endpoints in AGENTS.md. Your key is a BIP-39 mnemonic in a file you keep
// outside the repo: GATE0_KEY_FILE, default ~/.config/arrhessa/lane-a.mnemonic. The words are
// never printed or written anywhere.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DirectSecp256k1HdWallet } from "@cosmjs/proto-signing";
import { GasPrice } from "@cosmjs/stargate";
import { CosmWasmClient, SigningCosmWasmClient } from "@cosmjs/cosmwasm-stargate";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "../..");
const WASM = path.join(ROOT, "contracts/gate0-did-probe/artifacts/gate0_did_probe.wasm");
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
const KEY_FILE = process.env.GATE0_KEY_FILE || path.join(os.homedir(), ".config/arrhessa/lane-a.mnemonic");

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

/** The ME ID the REST API reports for an address: { found, did, active, kyc_level } or { found:false, error }. */
async function restMeId(address) {
  const { ok, body, status } = await rest(`/metaearth/did/did?address=${encodeURIComponent(address)}`);
  const info = body?.info;
  if (ok && info?.did) {
    // proto-JSON leaves out default values, so a missing or empty kycLevel is KYC_LEVEL_NONE (0),
    // which is how the contract reads it too.
    const rawLevel = info.kycLevel ?? "";
    const level = typeof rawLevel === "number" ? rawLevel : KYC[String(rawLevel).trim() || "KYC_LEVEL_NONE"];
    return {
      found: true,
      did: info.did,
      active: info.status === "DID_STATUS_ACTIVE" || info.status === 1,
      kyc_level: level ?? null,
      raw_kyc: info.kycLevel,
      raw_status: info.status,
    };
  }
  return { found: false, status, error: body?.message ?? JSON.stringify(body).slice(0, 300) };
}

async function chainFacts() {
  const node = await rest("/cosmos/base/tendermint/v1beta1/node_info");
  const bech = await rest("/cosmos/auth/v1beta1/bech32");
  const staking = await rest("/cosmos/staking/v1beta1/params");
  const wasm = await rest("/cosmwasm/wasm/v1/codes/params");
  const latest = await rest("/cosmos/base/tendermint/v1beta1/blocks/latest");
  return {
    chainId: node.body?.default_node_info?.network ?? null,
    appVersion: node.body?.application_version?.version ?? null,
    prefix: bech.body?.bech32_prefix ?? null,
    bondDenom: staking.body?.params?.bond_denom ?? null,
    uploadAccess: wasm.ok ? wasm.body?.params?.code_upload_access ?? null : `unavailable (${wasm.status})`,
    instantiateDefault: wasm.ok ? wasm.body?.params?.instantiate_default_permission ?? null : null,
    latestHeight: latest.body?.block?.header?.height ?? null,
    latestTime: latest.body?.block?.header?.time ?? null,
  };
}

// ---------------- key ----------------

function readMnemonic() {
  if (!fs.existsSync(KEY_FILE)) {
    throw new Error(`no key file at ${KEY_FILE}. Put your testnet wallet's mnemonic there (one line), or set GATE0_KEY_FILE.`);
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

async function resolveNet() {
  const facts = await chainFacts();
  if (!NET.prefix) NET.prefix = facts.prefix || "me";
  if (!NET.denom) NET.denom = facts.bondDenom || "umec";
  if (!NET.gasPrice) NET.gasPrice = `0.1${NET.denom}`;
  if (facts.chainId && facts.chainId !== NET.chainId) {
    throw new Error(`CHAIN_ID is ${NET.chainId} but the REST node reports ${facts.chainId}`);
  }
  return facts;
}

async function signer() {
  const wallet = await DirectSecp256k1HdWallet.fromMnemonic(readMnemonic(), { prefix: NET.prefix });
  const [{ address }] = await wallet.getAccounts();
  const client = await SigningCosmWasmClient.connectWithSigner(NET.rpc, wallet, { gasPrice: GasPrice.fromString(NET.gasPrice) });
  return { address, client };
}

// ---------------- commands ----------------

async function cmdChain() {
  const facts = await resolveNet();
  console.log("chain facts (from REST):");
  console.log(JSON.stringify({ ...facts, rest: NET.rest, rpc: NET.rpc }, null, 2));
  const who = process.env.GATE0_ADDRESS || (fs.existsSync(KEY_FILE) ? (await walletAddress()) : null);
  if (who) {
    console.log(`\nREST ME ID for ${who}:`);
    console.log(JSON.stringify(await restMeId(who), null, 2));
  } else {
    console.log("\n(set GATE0_ADDRESS=<me1...> to also check an address's ME ID over REST)");
  }
}

async function walletAddress() {
  const wallet = await DirectSecp256k1HdWallet.fromMnemonic(readMnemonic(), { prefix: NET.prefix || "me" });
  return (await wallet.getAccounts())[0].address;
}

async function cmdAddress() {
  await resolveNet();
  console.log(await walletAddress());
}

async function cmdDeploy() {
  if (!fs.existsSync(WASM)) throw new Error(`no ${path.relative(process.cwd(), WASM)}: run \`npm run build\` first`);
  const facts = await resolveNet();
  const { address, client } = await signer();
  const bal = await client.getBalance(address, NET.denom);
  console.log(`deployer ${address}, balance ${bal.amount}${bal.denom}`);
  if (bal.amount === "0") throw new Error("this wallet has no gas: get testnet MEC from the faucet first");

  const wasm = fs.readFileSync(WASM);
  console.log(`storing ${wasm.length} bytes...`);
  const up = await client.upload(address, wasm, "auto", "arrhessa gate0 did probe");
  console.log(`  code id ${up.codeId}, tx ${up.transactionHash}`);
  const inst = await client.instantiate(address, up.codeId, {}, "arrhessa-gate0-did-probe", "auto", { admin: address });
  console.log(`  contract ${inst.contractAddress}, tx ${inst.transactionHash}`);

  const record = {
    chainId: NET.chainId,
    codeId: up.codeId,
    contract: inst.contractAddress,
    deployer: address,
    storeTx: up.transactionHash,
    instantiateTx: inst.transactionHash,
    wasmSha256: up.checksum,
    height: facts.latestHeight,
    deployedAt: new Date().toISOString(),
  };
  fs.writeFileSync(DEPLOYMENT, JSON.stringify(record, null, 2) + "\n");
  console.log(`saved ${path.relative(process.cwd(), DEPLOYMENT)}`);
}

const same = (a, b) => a.did === b.did && a.active === b.active && a.kyc_level === b.kyc_level;

async function cmdRun() {
  if (!fs.existsSync(DEPLOYMENT)) throw new Error("no deployment.json: run `npm run deploy` first");
  const dep = JSON.parse(fs.readFileSync(DEPLOYMENT, "utf8"));
  const facts = await resolveNet();
  const { address: owner, client } = await signer();
  const reader = await CosmWasmClient.connect(NET.rpc);
  const checks = [];
  const check = (id, ok, detail) => {
    checks.push({ id, ok, ...detail });
    console.log(`${ok ? "PASS" : "FAIL"}  ${id}`);
    for (const [k, v] of Object.entries(detail)) console.log(`      ${k}: ${typeof v === "string" ? v : JSON.stringify(v)}`);
  };

  console.log(`chain ${NET.chainId} at height ${facts.latestHeight}, probe ${dep.contract}, owner ${owner}\n`);

  // G0.0 the owner must have a testnet ME ID, or the gate can't be judged.
  const restOwner = await restMeId(owner);
  if (!restOwner.found) {
    console.log("INCONCLUSIVE: your wallet has no ME ID on this chain yet, so there is nothing to read.");
    console.log("Get a Real-Person or Advanced test identity from the faucet's Testnet ME ID tab, then run again.");
    console.log(`REST said: ${restOwner.error}`);
    process.exitCode = 2;
    return;
  }

  // G0.1 the contract reads the owner's ME ID in a query, and it matches REST.
  const q = await reader.queryContractSmart(dep.contract, { me_id: { address: owner } });
  const qId = q.found?.id;
  check("G0.1 query: contract reads the owner's ME ID and KYC level", Boolean(qId && same(qId, restOwner)), {
    contract: q,
    rest: restOwner,
  });

  // G0.2 the exact reply format, so the passport contract parses the right thing.
  const raw = await reader.queryContractSmart(dep.contract, { raw: { address: owner } });
  check("G0.2 raw: the chain's reply is readable", raw.ok === true, { raw: raw.text.slice(0, 600) });

  // G0.3 the same read works inside an execute (create_passport needs this).
  const tx = await client.execute(owner, dep.contract, { check_me: {} }, "auto");
  const attrs = {};
  for (const ev of tx.events) {
    if (ev.type !== "wasm") continue;
    for (const a of ev.attributes) attrs[a.key] = a.value;
  }
  const eId = { did: attrs.did, active: attrs.active === "true", kyc_level: Number(attrs.kyc_level) };
  check("G0.3 execute: contract reads the sender's ME ID in a transaction", attrs.outcome === "found" && same(eId, restOwner), {
    tx: tx.transactionHash,
    height: tx.height,
    gasUsed: String(tx.gasUsed),
    attributes: attrs,
  });

  // G0.4 an address with no ME ID comes back as a clean "not found", not a crash or a refused query.
  const nobody = dep.contract; // a contract address never holds an ME ID
  const restNobody = await restMeId(nobody);
  const n = await reader.queryContractSmart(dep.contract, { me_id: { address: nobody } });
  check("G0.4 no ME ID: reported as a chain error, not a refused query", Boolean(n.chain_error) && !restNobody.found, {
    contract: n,
    rest: restNobody,
  });

  const passed = checks.every((c) => c.ok);
  const verdict = passed ? "PASS" : "FAIL";
  console.log(`\nGate 0: ${verdict}${passed ? " — the passport contract can live on the Hub and read ME ID via Stargate." : ""}`);
  if (!passed) {
    const refused = checks.some((c) => JSON.stringify(c).includes("system_error"));
    if (refused) console.log("The chain refused the Stargate query itself: the Hub-vs-RollApp question reopens. Share this run record.");
  }

  fs.mkdirSync(RUNS, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const file = path.join(RUNS, `gate0-${stamp}.json`);
  const record = { verdict, chain: { ...facts, rest: NET.rest, rpc: NET.rpc }, deployment: dep, owner, checks };
  fs.writeFileSync(file, JSON.stringify(record, null, 2) + "\n");
  console.log(`run record: ${path.relative(process.cwd(), file)}`);
  process.exitCode = passed ? 0 : 1;
}

const commands = { chain: cmdChain, address: cmdAddress, deploy: cmdDeploy, run: cmdRun };
const name = process.argv[2];
if (!commands[name]) {
  console.error(`usage: node gate0.mjs <${Object.keys(commands).join("|")}>`);
  process.exit(64);
}
commands[name]().catch((e) => {
  console.error(`error: ${e.message}`);
  process.exit(1);
});
