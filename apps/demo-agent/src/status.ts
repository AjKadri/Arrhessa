// An hourly look at the two wallets that run dry: the one that tops up new users and the team
// wallet that keeps the demo agent going. Warnings go to the log, and the last check is served to
// this machine only.
import { createServer, type Server } from "node:http";
import { formatMec, parseMec } from "@arrhessa/core";

const TOPUP_LOW = parseMec("1.5");
const TEAM_LOW = parseMec("1");

export interface MonitorOptions {
  team: string;
  /** The top-up wallet's public address. Without it only the team wallet is checked. */
  topup: string | undefined;
  read: (address: string) => Promise<bigint>;
  log: (line: string) => void;
}

interface Wallet {
  address: string;
  mec: string;
}

export function balanceMonitor({ team, topup, read, log }: MonitorOptions) {
  let status: {
    checkedAt: string | null;
    ok: boolean;
    warnings: string[];
    topupWallet?: Wallet | undefined;
    teamWallet?: Wallet | undefined;
  } = { checkedAt: null, ok: false, warnings: ["not checked yet"] };

  async function check() {
    const checkedAt = new Date().toISOString();
    const warnings: string[] = [];
    async function look(name: string, address: string, low: bigint): Promise<Wallet> {
      const amount = await read(address);
      if (amount < low) {
        warnings.push(
          `the ${name} wallet ${address} has ${formatMec(amount)} MEC, below ${formatMec(low)} MEC`,
        );
      }
      return { address, mec: formatMec(amount) };
    }
    try {
      // One after the other, to go easy on the testnet.
      const topupWallet = topup ? await look("top-up", topup, TOPUP_LOW) : undefined;
      const teamWallet = await look("team", team, TEAM_LOW);
      status = { checkedAt, ok: warnings.length === 0, warnings, topupWallet, teamWallet };
      for (const warning of warnings) log(`BALANCE WARNING: ${warning}`);
    } catch (error) {
      const failed = `BALANCE CHECK FAILED: ${(error as Error).message}`;
      status = { checkedAt, ok: false, warnings: [failed] };
      log(failed);
    }
  }

  function listen(port: number): Promise<Server> {
    const server = createServer((request, response) => {
      const found = request.method === "GET" && request.url === "/status";
      response.writeHead(found ? 200 : 404, { "content-type": "application/json" });
      response.end(JSON.stringify(found ? status : { error: "not found" }));
    });
    return new Promise((done, failed) => {
      server.once("error", failed);
      server.listen(port, "127.0.0.1", () => done(server));
    });
  }

  return { check, listen };
}
