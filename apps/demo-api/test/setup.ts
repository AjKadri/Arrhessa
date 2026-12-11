import { mkdtemp, rm } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createSettler, fileLedger } from "@arrhessa/middleware";
import { arrhessaFetch, memoryStore } from "@arrhessa/sdk";
import { agentKey, chain, chainId, contract } from "../../../packages/middleware/test/helpers.ts";
import { createDemoApi, spendGuard, type Llm } from "../src/index.ts";

export const stubLlm: Llm & { fail?: Error } = {
  worstCaseMicroUsd: () => 100_000,
  async complete(_system, input) {
    if (this.fail) throw this.fail;
    return { text: `ok: ${input}`, costMicroUsd: 1000 };
  },
};

/** SDK -> demo API (paywall) -> mock chain. Only the model is stubbed. */
export async function setup(llm: Llm = stubLlm, capMicroUsd = 10_000_000) {
  const folder = await mkdtemp(join(tmpdir(), "arrhessa-"));
  const mock = await chain();
  const client = mock.as("relayer");
  const ledger = fileLedger(join(folder, "ledger.json"));
  const settlements: string[] = [];
  const settler = createSettler({
    client,
    ledger,
    onSettle: (e) => settlements.push(`${e.payee}@${e.seq}`),
  });
  const spend = spendGuard(join(folder, "spend.json"), capMicroUsd);
  const server = createDemoApi({
    client,
    chainId,
    contract,
    ledger,
    settler,
    payees: { summarise: "summarise", translate: "translate" },
    llm,
    spend,
  }).listen(0, "127.0.0.1");
  await new Promise((done) => server.once("listening", done));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  const view = await client.passport("1");
  const options = {
    passport: {
      id: 1n,
      chainId,
      contract,
      perCallCap: BigInt(view.per_call_cap),
      payees: view.allowed.map((a) => a.payee),
    },
    agentKey,
    store: memoryStore(),
  };
  const post = (path: string, body: unknown) =>
    arrhessaFetch(
      `${url}/${path}`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      },
      options,
    );
  const close = async () => {
    server.close();
    await rm(folder, { recursive: true, force: true });
  };
  return { mock, post, settler, ledger, spend, settlements, close };
}
