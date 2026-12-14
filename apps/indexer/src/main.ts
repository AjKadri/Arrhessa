import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { chainActivitySource } from "@arrhessa/chain";
import { httpActivitySource } from "@arrhessa/core";
import { createIndexer } from "./indexer.ts";

const env = process.env;
// The one setting that switches between the deployed contract and the simulation.
const mode = env.CONTRACT_MODE ?? "chain";
const simulated = mode === "mock";
const data = resolve(env.DATA_DIR ?? `.data/${mode}`);
mkdirSync(data, { recursive: true });

const indexer = createIndexer({
  file: resolve(data, "indexer.sqlite"),
  sources: {
    contract: simulated
      ? httpActivitySource(`${env.MOCK_URL ?? "http://localhost:8787"}/events`)
      : chainActivitySource({
          ...(env.RPC_URL && { rpc: env.RPC_URL }),
          ...(env.CONTRACT_ADDRESS && { contract: env.CONTRACT_ADDRESS }),
        }),
    api: httpActivitySource(`${env.API_URL ?? "http://localhost:8788"}/calls`),
  },
  simulated,
});
indexer.start();
const port = Number(env.INDEXER_PORT ?? 8789);
indexer.server.listen(port, () => console.log(`indexer on http://localhost:${port}`));
