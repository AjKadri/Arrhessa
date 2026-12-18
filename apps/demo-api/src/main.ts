import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { addressOf, contractInfo, httpContractClient, publicKeyOf } from "@arrhessa/core";
import { chainContractClient, DEPLOYMENT, keyFromMnemonic } from "@arrhessa/chain";
import { createSettler, fileLedger } from "@arrhessa/middleware";
import { createDemoApi } from "./app.ts";
import { callLog } from "./calls.ts";
import { llmFromEnv } from "./llm.ts";
import { spendGuard } from "./spend.ts";

const env = process.env;
function required(name: string): string {
  const value = env[name];
  if (!value) throw new Error(`${name} is not set`);
  return value;
}

const mode = env.CONTRACT_MODE || "chain";
const data = resolve(env.DATA_DIR || `.data/${mode}`);
mkdirSync(data, { recursive: true });

/** The contract, and what an IOU for it is signed for. */
async function connect() {
  if (mode === "mock") {
    const url = env.MOCK_URL || "http://localhost:8787";
    const info = await contractInfo(url);
    const relayer = addressOf(publicKeyOf(crypto.getRandomValues(new Uint8Array(32))));
    return {
      client: httpContractClient({ url, sender: relayer }),
      chainId: info.chain_id,
      contract: info.contract,
    };
  }
  // Settling costs gas, so on chain the settler needs a funded key of its own.
  // Its own wallet on purpose: it never falls back to the team wallet.
  const mnemonic = env.SETTLER_MNEMONIC;
  if (!mnemonic) {
    throw new Error(
      "SETTLER_MNEMONIC is not set. In chain mode the settler needs its own funded wallet to pay gas.",
    );
  }
  const contract = env.CONTRACT_ADDRESS || DEPLOYMENT.contract;
  const privateKey = await keyFromMnemonic(mnemonic);
  console.log(`settler pays gas from ${addressOf(publicKeyOf(privateKey))}`);
  return {
    client: chainContractClient({
      privateKey,
      contract,
      ...(env.RPC_URL && { rpc: env.RPC_URL }),
    }),
    chainId: DEPLOYMENT.chainId,
    contract,
  };
}

const { client, chainId, contract } = await connect();
const payees = {
  summarise: required("SUMMARISE_PAYEE"),
  translate: required("TRANSLATE_PAYEE"),
};
const ledger = fileLedger(resolve(data, "ledger.json"));
const settler = createSettler({
  client,
  ledger,
  everyMs: Number(env.SETTLE_EVERY_SECONDS || 30) * 1000,
  onSettle: (entry, events) =>
    console.log(`settled ${entry.payee} seq ${entry.seq}: ${events.map((e) => e.type).join(", ")}`),
  onError: (error, entry) => console.error(`settling ${entry.payee} failed:`, error),
});
settler.start(5000);

const llm = llmFromEnv();
if (!llm.configured) console.warn("no model key is set: paid calls will be refused, uncharged");
// A variable already in the shell wins over .env, so say where calls will actually go.
else console.log(`model calls go to ${env.ANTHROPIC_BASE_URL || "https://api.anthropic.com"}`);

const port = Number(env.API_PORT || 8788);
// Only this machine can connect unless HOST says otherwise; a reverse proxy fronts it in public.
const host = env.HOST || "127.0.0.1";
createDemoApi({
  client,
  chainId,
  contract,
  ledger,
  settler,
  payees,
  llm,
  calls: callLog(resolve(data, "calls.json")),
  spend: spendGuard(
    resolve(data, "llm-spend.json"),
    Number(env.LLM_DAILY_CAP_USD || "1") * 1_000_000,
  ),
}).listen(port, host, () => console.log(`demo APIs on http://${host}:${port}`));
