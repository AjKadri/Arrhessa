// Server only: bank transfers from the team wallet.
import { DirectSecp256k1HdWallet } from "@cosmjs/proto-signing";
import { sha256 } from "@cosmjs/crypto";
import { toHex } from "@cosmjs/encoding";
import { BroadcastTxError, calculateFee, GasPrice, SigningStargateClient } from "@cosmjs/stargate";
import { TxRaw } from "cosmjs-types/cosmos/tx/v1beta1/tx";
import type { Sender } from "./topup.ts";

// The testnet node's minimum.
const GAS_PRICE = "0.02umec";

export function teamSender(rpc: string, mnemonic: string, denom: string): Sender {
  async function connect() {
    const wallet = await DirectSecp256k1HdWallet.fromMnemonic(mnemonic, { prefix: "me" });
    const [account] = await wallet.getAccounts();
    const client = await SigningStargateClient.connectWithSigner(rpc, wallet);
    return { client, from: account!.address };
  }

  return {
    async sign(to, amount) {
      const { client, from } = await connect();
      const message = {
        typeUrl: "/cosmos.bank.v1beta1.MsgSend",
        value: { fromAddress: from, toAddress: to, amount: [{ denom, amount: String(amount) }] },
      };
      const fee = calculateFee(200_000, GasPrice.fromString(GAS_PRICE));
      const expires = BigInt((await client.getHeight()) + 100);
      const signed = await client.sign(from, [message], fee, "", undefined, expires);
      const bytes = TxRaw.encode(signed).finish();
      return {
        hash: toHex(sha256(bytes)).toUpperCase(),
        async broadcast() {
          try {
            return (await client.broadcastTx(bytes)).code === 0;
          } catch (error) {
            if (error instanceof BroadcastTxError) return false;
            throw error;
          }
        },
      };
    },
    async find(hash) {
      const { client } = await connect();
      const tx = await client.getTx(hash);
      return tx ? (tx.code === 0 ? "ok" : "failed") : "unknown";
    },
  };
}
