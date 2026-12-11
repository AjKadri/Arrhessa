// Creates the team wallet for top-ups and keeps its phrase in apps/web/.env.local.
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { DirectSecp256k1HdWallet } from "@cosmjs/proto-signing";

const file = ".env.local";
if (existsSync(file) && readFileSync(file, "utf8").includes("TOPUP_MNEMONIC=")) {
  throw new Error(`TOPUP_MNEMONIC is already in ${file}`);
}
const wallet = await DirectSecp256k1HdWallet.generate(24, { prefix: "me" });
appendFileSync(file, `TOPUP_MNEMONIC="${wallet.mnemonic}"\n`, { mode: 0o600 });
const [account] = await wallet.getAccounts();
console.log(`Team wallet: ${account!.address}\nFund it from the faucet. Phrase saved in ${file}.`);
