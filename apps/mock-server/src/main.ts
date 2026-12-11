import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { readMeId } from "@arrhessa/core";
import { createMockServer } from "./server.ts";

const env = process.env;
const file = resolve(env.MOCK_STATE_FILE ?? ".data/mock-state.json");
mkdirSync(dirname(file), { recursive: true });
const port = Number(env.MOCK_PORT ?? 8787);

createMockServer({
  file,
  chainId: env.CHAIN_ID ?? "mechain_400-1",
  contract: env.CONTRACT_ADDRESS ?? "me1simulatedcontract",
  identity: (address) =>
    readMeId(env.REST_URL ?? "https://beta-hub-1317.explorer-testnet.me", address),
  grant: BigInt(env.MOCK_GRANT ?? "1000000000"),
}).listen(port, () => console.log(`simulated contract on http://localhost:${port}`));
