import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { httpActivitySource } from "@arrhessa/core";
import { createIndexer } from "./indexer.ts";

const env = process.env;
// The one setting that changes at integration.
const mode = env.CONTRACT_MODE ?? "mock";
if (mode !== "mock") {
  throw new Error("only CONTRACT_MODE=mock works until packages/chain exists");
}
const data = resolve(env.DATA_DIR ?? ".data");
mkdirSync(data, { recursive: true });

const indexer = createIndexer({
  file: resolve(data, "indexer.sqlite"),
  sources: {
    contract: httpActivitySource(`${env.MOCK_URL ?? "http://localhost:8787"}/events`),
    api: httpActivitySource(`${env.API_URL ?? "http://localhost:8788"}/calls`),
  },
  simulated: true,
});
indexer.start();
const port = Number(env.INDEXER_PORT ?? 8789);
indexer.server.listen(port, () => console.log(`indexer on http://localhost:${port}`));
