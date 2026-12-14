// Passport activity read from the contract's transactions over RPC.
import { PAGE_SIZE, type Activity, type ActivitySource } from "@arrhessa/core";
import { DEPLOYMENT } from "./config.ts";

export interface RpcTx {
  hash: string;
  height: string;
  index: number;
  tx_result: { events: { type: string; attributes: { key: string; value: string }[] }[] };
}

/** Room for this many events in one block when a position is packed into one number. */
const PER_BLOCK = 100_000;

/** What one transaction did to passports. `time` is filled in by the caller. */
export function activityOf(tx: RpcTx, contract: string): Activity[] {
  const records: Activity[] = [];
  tx.tx_result.events.forEach((event, position) => {
    const attributes = Object.fromEntries(event.attributes.map((a) => [a.key, a.value]));
    if (attributes["_contract_address"] !== contract) return;
    delete attributes["_contract_address"];
    delete attributes["msg_index"];
    let type: string;
    if (event.type.startsWith("wasm-")) type = event.type.slice("wasm-".length);
    // The contract has no event of its own for these two (spec: proposed).
    else if (attributes["action"] === "create_passport") type = "created";
    else if (attributes["action"] === "revoke") type = "revoked";
    else return;
    const passportId = attributes["passport_id"];
    if (!passportId) return;
    const id = Number(tx.height) * PER_BLOCK + tx.index * 100 + position;
    records.push({ id, time: 0, passportId, type, attributes, txHash: tx.hash });
  });
  return records;
}

export function chainActivitySource(
  options: { rpc?: string; contract?: string } = {},
): ActivitySource {
  const { rpc = DEPLOYMENT.rpc, contract = DEPLOYMENT.contract } = options;
  const times = new Map<string, number>();

  async function call<T>(path: string): Promise<T> {
    const response = await fetch(`${rpc}${path}`, { signal: AbortSignal.timeout(15_000) });
    const body = (await response.json()) as { result?: T; error?: { data?: string } };
    if (!body.result) throw new Error(`RPC refused: ${body.error?.data ?? response.status}`);
    return body.result;
  }

  async function blockTime(height: string): Promise<number> {
    let time = times.get(height);
    if (time === undefined) {
      const { header } = await call<{ header: { time: string } }>(`/header?height=${height}`);
      time = Date.parse(header.time);
      times.set(height, time);
    }
    return time;
  }

  return {
    async read(after) {
      const from = Math.floor(after / PER_BLOCK);
      const query = `wasm._contract_address='${contract}' AND tx.height>=${from}`;
      const found: { record: Activity; height: string }[] = [];
      for (let page = 1, seen = 0; found.length < PAGE_SIZE; page++) {
        const result = await call<{ txs: RpcTx[]; total_count: string }>(
          `/tx_search?query=${encodeURIComponent(`"${query}"`)}&order_by=%22asc%22&per_page=100&page=${page}`,
        );
        for (const tx of result.txs) {
          for (const record of activityOf(tx, contract)) {
            if (record.id > after) found.push({ record, height: tx.height });
          }
        }
        seen += result.txs.length;
        if (result.txs.length === 0 || seen >= Number(result.total_count)) break;
      }
      const records: Activity[] = [];
      for (const { record, height } of found.slice(0, PAGE_SIZE)) {
        records.push({ ...record, time: await blockTime(height) });
      }
      return { log: contract, records };
    },
  };
}
