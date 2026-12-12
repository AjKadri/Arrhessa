import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { addressOf, contractInfo, httpContractClient, publicKeyOf } from "@arrhessa/core";
import { createSettler, fileLedger } from "@arrhessa/middleware";
import { createDemoApi } from "./app.ts";
import { callLog } from "./calls.ts";
import { claudeLlm } from "./llm.ts";
import { spendGuard } from "./spend.ts";

const env = process.env;
function required(name: string): string {
  const value = env[name];
  if (!value) throw new Error(`${name} is not set`);
  return value;
}

if ((env.CONTRACT_MODE ?? "mock") !== "mock") {
  throw new Error("only CONTRACT_MODE=mock works until packages/chain exists");
}
const url = env.MOCK_URL ?? "http://localhost:8787";
const data = resolve(env.DATA_DIR ?? ".data");
mkdirSync(data, { recursive: true });

const { chain_id, contract } = await contractInfo(url);
const payees = {
  summarise: required("SUMMARISE_PAYEE"),
  translate: required("TRANSLATE_PAYEE"),
};
const relayer = addressOf(publicKeyOf(crypto.getRandomValues(new Uint8Array(32))));
const client = httpContractClient({ url, sender: relayer });
const ledger = fileLedger(resolve(data, "ledger.json"));
const settler = createSettler({
  client,
  ledger,
  onError: (error, entry) => console.error(`settling ${entry.payee} failed:`, error),
});
settler.start();

const port = Number(env.API_PORT ?? 8788);
createDemoApi({
  client,
  chainId: chain_id,
  contract,
  ledger,
  settler,
  payees,
  llm: claudeLlm(),
  calls: callLog(resolve(data, "calls.json")),
  spend: spendGuard(
    resolve(data, "llm-spend.json"),
    Number(env.LLM_DAILY_CAP_USD ?? "1") * 1_000_000,
  ),
}).listen(port, () => console.log(`demo APIs on http://localhost:${port}`));
