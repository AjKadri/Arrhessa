// Moves MEC between our own test wallets: send.ts <MNEMONIC_ENV_NAME> <to address> <amount in MEC>.
// The phrase is read from the environment and never printed.
import { SigningStargateClient } from "@cosmjs/stargate";
import { DirectSecp256k1Wallet } from "@cosmjs/proto-signing";
import { parseMec } from "@arrhessa/core";
import { DEPLOYMENT } from "../src/config.ts";
import { feeFor } from "../src/client.ts";
import { keyFromMnemonic } from "../src/keys.ts";

const [name, to, amount] = process.argv.slice(2);
const phrase = name && process.env[name];
if (!phrase || !to || !amount) {
  throw new Error("usage: send.ts <MNEMONIC_ENV_NAME> <to> <amount MEC>; the variable must be set");
}
const wallet = await DirectSecp256k1Wallet.fromKey(await keyFromMnemonic(phrase), "me");
const [from] = await wallet.getAccounts();
const client = await SigningStargateClient.connectWithSigner(DEPLOYMENT.rpc, wallet);
const result = await client.sendTokens(
  from!.address,
  to,
  [{ denom: DEPLOYMENT.denom, amount: parseMec(amount).toString() }],
  feeFor(100_000),
);
console.log(`${from!.address} -> ${to}: ${amount} MEC, tx ${result.transactionHash}, code ${result.code}`);
