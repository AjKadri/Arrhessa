// ContractClient over the deployed CosmWasm contract.
import {
  ChainUnreachable,
  type ContractClient,
  type ContractEvent,
  type Passport,
  type PassportByDidResponse,
  type VerifyResponse,
} from "@arrhessa/core";
import { CosmWasmClient, SigningCosmWasmClient } from "@cosmjs/cosmwasm-stargate";
import { sha256 } from "@cosmjs/crypto";
import { toHex, toUtf8 } from "@cosmjs/encoding";
import { DirectSecp256k1Wallet } from "@cosmjs/proto-signing";
import { MsgExecuteContract } from "cosmjs-types/cosmwasm/wasm/v1/tx";
import { TxRaw } from "cosmjs-types/cosmos/tx/v1beta1/tx";
import { DEPLOYMENT } from "./config.ts";

export interface ChainOptions {
  rpc?: string;
  contract?: string;
  /** Signs transactions and pays their gas. Without it the client only reads. */
  privateKey?: Uint8Array;
}

/** ME Hub refuses any transaction paying less than this. */
export const MIN_FEE = 10_000;
/** In base units per unit of gas. */
const GAS_PRICE = 0.1;

export const feeFor = (simulatedGas: number) => {
  const gas = Math.ceil(simulatedGas * 1.4);
  const amount = String(Math.max(MIN_FEE, Math.ceil(gas * GAS_PRICE)));
  return { gas: String(gas), amount: [{ denom: DEPLOYMENT.denom, amount }] };
};

const TRANSPORT =
  /fetch failed|failed to fetch|load failed|ECONN|ETIMEDOUT|EAI_AGAIN|ENOTFOUND|EPIPE|UND_ERR|socket|network|timed? ?out|status( on response)?:? (403|429|5\d\d)|status code (403|429|5\d\d)/i;

/** Tells "the chain cannot be reached" apart from "the chain or the contract said no". */
export function chainError(error: unknown): Error {
  const e = error as Error & { cause?: { code?: string; message?: string } };
  const text = `${e.message} ${e.cause?.code ?? ""} ${e.cause?.message ?? ""}`;
  return TRANSPORT.test(text) ? new ChainUnreachable("the chain is unreachable") : e;
}

export interface SentTx {
  hash: string;
  height: number;
  events: readonly { type: string; attributes: readonly { key: string; value: string }[] }[];
}

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

// One sender's transactions go one at a time: each needs the next account sequence.
const queues = new Map<string, Promise<unknown>>();
export function inTurn<T>(address: string, task: () => Promise<T>): Promise<T> {
  const result = (queues.get(address) ?? Promise.resolve()).then(task);
  queues.set(
    address,
    result.catch(() => {}),
  );
  return result;
}

/** Signs once and waits for that hash, so a dropped connection can never send it twice. */
export async function send(
  client: SigningCosmWasmClient,
  sender: string,
  messages: Parameters<SigningCosmWasmClient["sign"]>[1],
): Promise<SentTx> {
  const fee = feeFor(await client.simulate(sender, messages, ""));
  const bytes = TxRaw.encode(await client.sign(sender, messages, fee, "")).finish();
  const hash = toHex(sha256(bytes)).toUpperCase();
  try {
    await client.broadcastTxSync(bytes);
  } catch (error) {
    // Refused outright, unless it only looks like the connection dropped.
    if (!(chainError(error) instanceof ChainUnreachable)) throw error;
  }
  const deadline = Date.now() + 90_000;
  while (Date.now() < deadline) {
    await sleep(2000);
    const tx = await client.getTx(hash).catch(() => null);
    if (!tx) continue;
    if (tx.code !== 0) throw new Error(`transaction ${hash} failed: ${tx.rawLog}`);
    return { hash, height: tx.height, events: tx.events };
  }
  throw new ChainUnreachable(`transaction ${hash} was not seen on chain; check it before retrying`);
}

/** The contract's own events (`wasm-…`), without what the chain adds to them. */
export function contractEvents(events: SentTx["events"]): ContractEvent[] {
  return events
    .filter((e) => e.type.startsWith("wasm-"))
    .map(
      (e) =>
        ({
          type: e.type.slice("wasm-".length),
          attributes: Object.fromEntries(
            e.attributes
              .filter((a) => a.key !== "_contract_address" && a.key !== "msg_index")
              .map((a) => [a.key, a.value]),
          ),
        }) as ContractEvent,
    );
}

export async function signer(privateKey: Uint8Array, rpc: string = DEPLOYMENT.rpc) {
  const wallet = await DirectSecp256k1Wallet.fromKey(privateKey, "me");
  const [account] = await wallet.getAccounts();
  const client = await SigningCosmWasmClient.connectWithSigner(rpc, wallet);
  return { client, address: account!.address };
}

export function chainContractClient(options: ChainOptions = {}): ContractClient {
  const { rpc = DEPLOYMENT.rpc, contract = DEPLOYMENT.contract, privateKey } = options;
  let reader: Promise<CosmWasmClient> | undefined;
  let writer: ReturnType<typeof signer> | undefined;

  async function query<T>(msg: object): Promise<T> {
    try {
      reader ??= CosmWasmClient.connect(rpc);
      return (await (await reader).queryContractSmart(contract, msg)) as T;
    } catch (error) {
      const translated = chainError(error);
      if (translated instanceof ChainUnreachable) reader = undefined;
      throw translated;
    }
  }

  return {
    async execute(msg, funds = 0n) {
      if (!privateKey) throw new Error("this client has no key to sign with");
      try {
        writer ??= signer(privateKey, rpc);
        const { client, address } = await writer;
        const message = {
          typeUrl: "/cosmwasm.wasm.v1.MsgExecuteContract",
          value: MsgExecuteContract.fromPartial({
            sender: address,
            contract,
            msg: toUtf8(JSON.stringify(msg)),
            funds: funds ? [{ denom: DEPLOYMENT.denom, amount: String(funds) }] : [],
          }),
        };
        const tx = await inTurn(address, () => send(client, address, [message]));
        return { events: contractEvents(tx.events), txHash: tx.hash };
      } catch (error) {
        const translated = chainError(error);
        if (translated instanceof ChainUnreachable) writer = undefined;
        throw translated;
      }
    },
    verify: (passport_id, payee) => query<VerifyResponse>({ verify: { passport_id, payee } }),
    passport: (passport_id) => query<Passport>({ passport: { passport_id } }),
    passportByDid: (did) => query<PassportByDidResponse>({ passport_by_did: { did } }),
  };
}
