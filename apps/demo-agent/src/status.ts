// An hourly look at the two wallets that run dry: the one that tops up new users and the team
// wallet that keeps the demo agent going. Warnings go to the log, and the last check is served to
// this machine only.
import { readFileSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { formatMec, parseMec } from "@arrhessa/core";

const TOPUP_LOW = parseMec("1.5");
const TEAM_LOW = parseMec("1");
const ALERT_EVERY_MS = 6 * 3600_000;

/** Posts to a phone through ntfy.sh. Anyone who knows the topic can read it, so it is a secret. */
export const ntfyAlert = (topic: string) => async (text: string) => {
  const response = await fetch(`https://ntfy.sh/${topic}`, {
    method: "POST",
    headers: { title: "Arrhessa wallet" },
    body: text,
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw new Error(`ntfy answered ${response.status}`);
};

export interface MonitorOptions {
  team: string;
  /** The top-up wallet's public address. Without it only the team wallet is checked. */
  topup: string | undefined;
  read: (address: string) => Promise<bigint>;
  log: (line: string) => void;
  /** Tells a person that a wallet is low, at most once in 6 hours for each wallet. */
  alert?: ((text: string) => Promise<void>) | undefined;
  /** Where the time of each wallet's last alert is kept, so a restart does not repeat it. */
  alertFile?: string;
  now?: () => number;
}

interface Wallet {
  address: string;
  mec: string;
}

export function balanceMonitor(options: MonitorOptions) {
  const { team, topup, read, log, alert, alertFile, now = Date.now } = options;
  const alerted = load();

  function load(): Record<string, number> {
    try {
      return JSON.parse(readFileSync(alertFile!, "utf8")) as Record<string, number>;
    } catch {
      return {};
    }
  }
  async function tell(wallet: string, text: string, at: number) {
    if (!alert || at - (alerted[wallet] ?? -Infinity) < ALERT_EVERY_MS) return;
    try {
      await alert(text);
    } catch (error) {
      log(`ALERT NOT SENT: ${(error as Error).message}`);
      return;
    }
    alerted[wallet] = at;
    if (alertFile) writeFileSync(alertFile, JSON.stringify(alerted));
  }
  let status: {
    checkedAt: string | null;
    ok: boolean;
    warnings: string[];
    topupWallet?: Wallet | undefined;
    teamWallet?: Wallet | undefined;
  } = { checkedAt: null, ok: false, warnings: ["not checked yet"] };

  async function check() {
    const at = now();
    const checkedAt = new Date(at).toISOString();
    const warnings: string[] = [];
    async function look(name: string, address: string, low: bigint): Promise<Wallet> {
      const amount = await read(address);
      if (amount < low) {
        const short = `has ${formatMec(amount)} MEC, below ${formatMec(low)} MEC`;
        warnings.push(`the ${name} wallet ${address} ${short}`);
        await tell(name, `Arrhessa: the ${name} wallet ${short}`, at);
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
