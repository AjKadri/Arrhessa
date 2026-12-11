// An agent process for the crash test: node crash-agent.ts <url> <store file> <calls>
import { arrhessaFetch } from "../src/index.ts";
import { fileStore } from "../src/node.ts";
import { agentKey, passport } from "./server.ts";

const [url, file, calls] = process.argv.slice(2) as [string, string, string];
const options = { passport, agentKey, store: fileStore(file) };
for (let i = 0; i < Number(calls); i++) {
  const response = await arrhessaFetch(`${url}/summarise`, {}, options);
  if (response.status !== 200) throw new Error(`status ${response.status}`);
}
