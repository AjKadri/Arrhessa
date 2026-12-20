// Server only: bank transfers from the team wallet.
import { DirectSecp256k1HdWallet } from "@cosmjs/proto-signing";
import { sha256 } from "@cosmjs/crypto";
import { toHex } from "@cosmjs/encoding";
import { BroadcastTxError, SigningStargateClient } from "@cosmjs/stargate";
import { TxRaw } from "cosmjs-types/cosmos/tx/v1beta1/tx";
import { TOPUP_FEE, type Sender } from "./topup.ts";

export function teamSender(rpc: string, mnemonic: string, denom: string): Sender {
  async function connect() {
    const wallet = await DirectSecp256k1HdWallet.fromMnemonic(mnemonic, { prefix: "me" });
    const [account] = await wallet.getAccounts();
    const client = await SigningStargateClient.connectWithSigner(rpc, wallet);
    return { client, from: account!.address };
  }

  return {
    async balance() {
      const { client, from } = await connect();
      return BigInt((await client.getBalance(from, denom)).amount);
    },
    async height() {
      const { client } = await connect();
      return client.getHeight();
    },
    async sign(to, amount) {
      const { client, from } = await connect();
      const message = {
        typeUrl: "/cosmos.bank.v1beta1.MsgSend",
        value: { fromAddress: from, toAddress: to, amount: [{ denom, amount: String(amount) }] },
      };
      const fee = { gas: "200000", amount: [{ denom, amount: String(TOPUP_FEE) }] };
      const expires = (await client.getHeight()) + 100;
      const signed = await client.sign(from, [message], fee, "", undefined, BigInt(expires));
      const bytes = TxRaw.encode(signed).finish();
      return {
        hash: toHex(sha256(bytes)).toUpperCase(),
        expires,
        async broadcast() {
          try {
            const result = await client.broadcastTx(bytes);
            if (result.code !== 0) console.error(`top-up failed on chain: ${result.rawLog}`);
            return result.code === 0;
          } catch (error) {
            console.error(`top-up broadcast: ${(error as Error).message}`);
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
