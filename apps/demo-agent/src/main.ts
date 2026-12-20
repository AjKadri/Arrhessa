// The "Arrhessa demo agent": a real passport owned by the team wallet and an agent that uses it
// on a schedule, so the feed and the landing page show real history. It is an ordinary user of
// the product: it signs in with a wallet, creates passports, and pays the demo APIs with IOUs.
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { createHash, randomBytes } from "node:crypto";
import { resolve } from "node:path";
import {
  addressOf,
  formatMec,
  parseMec,
  publicKeyOf,
  readBalance,
  readMeId,
  type ContractClient,
} from "@arrhessa/core";
import { chainContractClient, DEPLOYMENT, keyFromMnemonic } from "@arrhessa/chain";
import { agentPassport, arrhessaFetch, rogueRun, RogueImpossible } from "@arrhessa/sdk";
import { fileStore } from "@arrhessa/sdk/node";
import {
  callsDue,
  canRefill,
  dayKey,
  DEFAULT_SCHEDULE,
  hourKey,
  hours,
  rogueDue,
  type Progress,
  type Schedule,
} from "./plan.ts";
import { balanceMonitor, ntfyAlert } from "./status.ts";

const env = process.env;
const REST = env.REST_URL || "https://beta-hub-1317.explorer-testnet.me";
const API_URL = env.API_URL || "http://localhost:8788";
const data = resolve(env.DEMO_AGENT_DIR || ".data/demo-agent");
mkdirSync(data, { recursive: true });

const toBase64 = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64");
const toHex = (bytes: Uint8Array) => Buffer.from(bytes).toString("hex");
const fromHex = (hex: string) => new Uint8Array(Buffer.from(hex, "hex"));
const mec = (text: string) => parseMec(text);

// What the main passport holds, in MEC. Small on purpose: it is refilled when it runs low.
const MAIN = { budget: mec("0.5"), bond: mec("0.2"), perCall: mec("0.01"), daily: mec("0.3") };
const REFILL_BELOW = mec("0.1");
/** One rogue passport: 0.03 MEC in the vault, 0.04 in the bond. */
const ROGUE = { budget: mec("0.03"), bond: mec("0.04"), perCall: mec("0.01"), daily: mec("0.1") };

const schedule: Schedule = (() => {
  const [activeFrom, activeTo] = hours(env.ACTIVE_HOURS_UTC || "7-18");
  return {
    ...DEFAULT_SCHEDULE,
    callsPerHour: Number(env.CALLS_PER_HOUR || DEFAULT_SCHEDULE.callsPerHour),
    activeFrom,
    activeTo,
    rogueHour: Number(env.ROGUE_HOUR_UTC || DEFAULT_SCHEDULE.rogueHour),
    rogueMaxStrikes: Number(env.ROGUE_MAX_STRIKES || DEFAULT_SCHEDULE.rogueMaxStrikes),
  };
})();

interface Rogue {
  id: string;
  at: number;
  revokedAt?: number;
  withdrawn?: boolean;
}
interface State {
  passportId?: string;
  progress: Progress;
  rogues: Rogue[];
}

const stateFile = resolve(data, "state.json");
const load = (): State =>
  existsSync(stateFile)
    ? (JSON.parse(readFileSync(stateFile, "utf8")) as State)
    : { progress: {}, rogues: [] };
function save(state: State) {
  writeFileSync(`${stateFile}.tmp`, JSON.stringify(state, null, 2));
  renameSync(`${stateFile}.tmp`, stateFile);
}

const log = (line: string) => console.log(`${new Date().toISOString()} ${line}`);

// --- keys ---------------------------------------------------------------------------------

async function ownerKey(): Promise<Uint8Array> {
  const phrase = env.DEMO_OWNER_MNEMONIC || env.TOPUP_MNEMONIC;
  if (!phrase)
    throw new Error("TOPUP_MNEMONIC (the team wallet) or DEMO_OWNER_MNEMONIC is not set");
  return keyFromMnemonic(phrase);
}

/** The agent's own key, kept apart from the owner's. Created on first use, never printed. */
function agentKey(): Uint8Array {
  if (env.DEMO_AGENT_KEY) return fromHex(env.DEMO_AGENT_KEY);
  const file = resolve("../../.env");
  const key = randomBytes(32);
  appendFileSync(file, `\nDEMO_AGENT_KEY=${toHex(key)}\n`, { mode: 0o600 });
  log(`created DEMO_AGENT_KEY in ${file}`);
  return new Uint8Array(key);
}

/** A key for one rogue passport, so each has its own agent. */
const rogueKey = (key: Uint8Array, day: string) =>
  new Uint8Array(createHash("sha256").update(key).update(`rogue ${day}`).digest());

// --- chain --------------------------------------------------------------------------------

const chain = { chainId: DEPLOYMENT.chainId, contract: DEPLOYMENT.contract };
const reader = chainContractClient();

async function apis() {
  const response = await fetch(`${API_URL}/apis`);
  const { apis } = (await response.json()) as {
    apis: { name: string; path: string; payee: string; price: string }[];
  };
  return apis;
}

async function create(
  owner: ContractClient,
  did: string,
  key: Uint8Array,
  p: typeof MAIN,
  allowance: bigint,
): Promise<{ id: string; txHash?: string | undefined }> {
  const list = await apis();
  const pubkey = toBase64(publicKeyOf(key));
  const { txHash } = await owner.execute(
    {
      create_passport: {
        agent_pubkey: pubkey,
        budget: p.budget.toString(),
        bond: p.bond.toString(),
        per_call_cap: p.perCall.toString(),
        daily_cap: p.daily.toString(),
        allowed: list.map((a) => ({ payee: a.payee, allowance: allowance.toString() })),
      },
    },
    p.budget + p.bond,
  );
  const mine = (await reader.passportByDid(did)).passports.find((x) => x.agent_pubkey === pubkey);
  if (!mine) throw new Error("the passport was created but is not listed under the owner's DID");
  return { id: mine.passport_id, txHash };
}

// --- actions ------------------------------------------------------------------------------

const TEXTS = [
  "An agent passport limits what an AI agent can spend, and lets anyone check its record.",
  "Every call is paid with a signed running IOU that settles on chain in batches.",
  "If an agent overspends, the contract refuses it, records a strike and repays the API from the bond.",
  "The owner is a verified person, so a strike counts against a real identity.",
];

async function makeCalls(state: State, key: Uint8Array, count: number): Promise<number> {
  const list = await apis();
  const store = fileStore(resolve(data, "iou-state.json"));
  const passport = await agentPassport(reader, state.passportId!, chain);
  let served = 0;
  for (let i = 0; i < count; i++) {
    const api = list[((Date.now() / 3600_000 + i) % list.length) | 0]!;
    const text = TEXTS[Math.floor(Math.random() * TEXTS.length)]!;
    try {
      const response = await arrhessaFetch(
        `${API_URL}${api.path}`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ text, to: "French" }),
        },
        { passport, agentKey: key, store },
      );
      if (response.ok) served++;
      else log(`${api.path} not served: ${response.status} ${await response.text()}`);
    } catch (error) {
      log(`${api.path} failed: ${(error as Error).message}`);
    }
  }
  return served;
}

async function goRogue(owner: ContractClient, did: string, key: Uint8Array, state: State) {
  const day = dayKey(new Date());
  const rKey = rogueKey(key, day);
  const { id, txHash } = await create(owner, did, rKey, ROGUE, mec("0.04"));
  state.rogues.push({ id, at: Date.now() });
  state.progress.lastRogueDay = day;
  save(state);
  log(`rogue passport ${id} created (${txHash})`);
  const list = await apis();
  const [a, b] = list;
  const result = await rogueRun({
    client: reader,
    passportId: id,
    chain,
    agentKey: rKey,
    store: fileStore(resolve(data, "iou-state.json")),
    price: mec("0.01"),
    calls: [
      { url: `${API_URL}${a!.path}`, payee: a!.payee, body: { text: TEXTS[0], to: "French" } },
      { url: `${API_URL}${b!.path}`, payee: b!.payee, body: { text: TEXTS[1], to: "French" } },
    ],
  });
  log(
    `rogue run on passport ${id}: ${result.units} calls' worth to each API, statuses ${result.responses
      .map((r) => r.status)
      .join(", ")}; the API settles within 2 minutes`,
  );
}

/** Revokes finished rogue passports and takes back what is left once the grace period is over. */
async function tidy(owner: ContractClient, state: State) {
  const now = Date.now();
  for (const rogue of state.rogues) {
    if (rogue.withdrawn) continue;
    try {
      if (!rogue.revokedAt && now - rogue.at > 15 * 60_000) {
        await owner.execute({ revoke: { passport_id: rogue.id } });
        rogue.revokedAt = now;
        log(`revoked rogue passport ${rogue.id}`);
      } else if (rogue.revokedAt && now - rogue.revokedAt > 11 * 60_000) {
        await owner.execute({ withdraw: { passport_id: rogue.id } });
        rogue.withdrawn = true;
        log(`withdrew what was left of rogue passport ${rogue.id}`);
      }
    } catch (error) {
      log(`tidy ${rogue.id}: ${(error as Error).message}`);
    }
    save(state);
  }
}

async function refill(owner: ContractClient, address: string, state: State) {
  const passport = await reader.passport(state.passportId!);
  if (passport.status !== "active" || BigInt(passport.budget_remaining) >= REFILL_BELOW) return;
  const balance = await readBalance(REST, address, DEPLOYMENT.denom);
  if (!canRefill(balance, MAIN.budget)) {
    log(
      `vault low (${formatMec(passport.budget_remaining)} MEC) and the team wallet cannot refill`,
    );
    return;
  }
  const { txHash } = await owner.execute(
    { deposit: { passport_id: state.passportId!, target: "budget" } },
    MAIN.budget,
  );
  log(`refilled the vault with ${formatMec(MAIN.budget)} MEC (${txHash})`);
}

// --- costs --------------------------------------------------------------------------------

/** One line an hour: balances of the two wallets that pay, and what was done. */
async function snapshot(address: string, settler: string | undefined, calls: number) {
  const [team, set] = await Promise.all([
    readBalance(REST, address, DEPLOYMENT.denom),
    settler ? readBalance(REST, settler, DEPLOYMENT.denom) : Promise.resolve(0n),
  ]);
  appendFileSync(
    resolve(data, "costs.jsonl"),
    `${JSON.stringify({ time: new Date().toISOString(), team: team.toString(), settler: set.toString(), calls })}\n`,
  );
}

// --- commands -----------------------------------------------------------------------------

async function identity() {
  const key = await ownerKey();
  const address = addressOf(publicKeyOf(key));
  const id = await readMeId(REST, address);
  if (!id) {
    throw new Error(
      `${address} has no ME ID yet. Apply for a Testnet ME ID for it at mec.me/en-US/faucet, then run this again.`,
    );
  }
  return { key, address, did: id.did, owner: chainContractClient({ privateKey: key }) };
}

async function setup() {
  const { address, did, owner } = await identity();
  const key = agentKey();
  const state = load();
  if (state.passportId) {
    log(`passport ${state.passportId} already exists`);
    return;
  }
  const { id, txHash } = await create(owner, did, key, MAIN, mec("0.25"));
  state.passportId = id;
  save(state);
  log(`team passport ${id} created for ${address}, ME ID ${did}; tx ${txHash}`);
}

async function run() {
  const { address, did, owner } = await identity();
  const key = agentKey();
  const state = load();
  if (!state.passportId) throw new Error("no passport yet: run setup first");
  const settler = env.SETTLER_MNEMONIC
    ? addressOf(publicKeyOf(await keyFromMnemonic(env.SETTLER_MNEMONIC)))
    : undefined;
  log(
    `demo agent for passport ${state.passportId}: ${schedule.callsPerHour} calls an hour, ${schedule.activeFrom}-${schedule.activeTo} UTC, rogue after ${schedule.rogueHour}:00`,
  );

  const monitor = balanceMonitor({
    team: address,
    topup: env.TOPUP_ADDRESS,
    read: (wallet) => readBalance(REST, wallet, DEPLOYMENT.denom),
    log,
    alert: env.NTFY_TOPIC ? ntfyAlert(env.NTFY_TOPIC) : undefined,
    alertFile: resolve(data, "alerts.json"),
  });
  // For the operator only: it listens on this machine and nothing proxies to it.
  await monitor.listen(Number(env.STATUS_PORT || 8799));
  await monitor.check();
  setInterval(() => void monitor.check(), 3600_000);

  let busy = false;
  const tick = async () => {
    if (busy) return;
    busy = true;
    try {
      const now = new Date();
      const due = callsDue(now, state.progress, schedule);
      let served = 0;
      if (due > 0) {
        state.progress.lastCallHour = hourKey(now);
        save(state);
        served = await makeCalls(state, key, due);
        log(`${served} of ${due} paid calls served`);
        await snapshot(address, settler, served);
      }
      await refill(owner, address, state);
      const { strikes } = await reader.passportByDid(did);
      if (rogueDue(now, state.progress, strikes, schedule)) {
        try {
          await goRogue(owner, did, key, state);
        } catch (error) {
          if (!(error instanceof RogueImpossible)) throw error;
          log(`no rogue run: ${error.message}`);
        }
      }
      await tidy(owner, state);
    } catch (error) {
      log(`tick failed: ${(error as Error).message}`);
    } finally {
      busy = false;
    }
  };
  await tick();
  setInterval(() => void tick(), 60_000);
}

const command = process.argv[2];
if (command === "setup") await setup();
else if (command === "run") await run();
else if (command === "test-alert") {
  if (!env.NTFY_TOPIC) throw new Error("NTFY_TOPIC is not set");
  await ntfyAlert(env.NTFY_TOPIC)("Arrhessa test alert: low-wallet warnings will arrive here.");
  log("test alert sent");
} else {
  console.error("usage: main.ts setup | run | test-alert");
  process.exit(1);
}
