import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { balanceMonitor } from "../src/status.ts";

const team = "me1x6ycgn0wmhtxgw0p8vercu8uzsuqnrryt8lwnp";
const topup = "me1hdf5qpwt3wnet2gmzt6px8yey5t04ex60se3gd";
let close: (() => void) | undefined;
afterEach(() => close?.());

function make(balances: Record<string, bigint | Error>) {
  const lines: string[] = [];
  const monitor = balanceMonitor({
    team,
    topup,
    read: async (address) => {
      const value = balances[address]!;
      if (value instanceof Error) throw value;
      return value;
    },
    log: (line) => lines.push(line),
  });
  return { monitor, lines };
}

async function served(monitor: ReturnType<typeof make>["monitor"], path: string) {
  const server = await monitor.listen(0);
  close = () => server.close();
  const { port } = server.address() as { port: number };
  return fetch(`http://127.0.0.1:${port}${path}`);
}

describe("balance check", () => {
  it("is quiet at the limits", async () => {
    const { monitor, lines } = make({ [team]: 100_000_000n, [topup]: 150_000_000n });
    await monitor.check();
    expect(lines).toEqual([]);
    expect(await (await served(monitor, "/status")).json()).toMatchObject({
      ok: true,
      warnings: [],
      topupWallet: { address: topup, mec: "1.5" },
      teamWallet: { address: team, mec: "1" },
    });
  });

  it("logs and shows each wallet that is below its limit", async () => {
    const { monitor, lines } = make({ [team]: 99_999_999n, [topup]: 149_999_999n });
    await monitor.check();
    expect(lines).toEqual([
      `BALANCE WARNING: the top-up wallet ${topup} has 1.49999999 MEC, below 1.5 MEC`,
      `BALANCE WARNING: the team wallet ${team} has 0.99999999 MEC, below 1 MEC`,
    ]);
    const body = (await (await served(monitor, "/status")).json()) as { ok: boolean };
    expect(body.ok).toBe(false);
  });

  it("does not call an unreadable balance fine", async () => {
    const { monitor, lines } = make({ [team]: new Error("down"), [topup]: 500_000_000n });
    await monitor.check();
    expect(lines).toEqual(["BALANCE CHECK FAILED: down"]);
    const body = (await (await served(monitor, "/status")).json()) as { ok: boolean };
    expect(body.ok).toBe(false);
  });

  it("serves nothing but the status", async () => {
    const { monitor } = make({ [team]: 0n, [topup]: 0n });
    expect((await served(monitor, "/other")).status).toBe(404);
  });
});

describe("phone alerts", () => {
  const folder = mkdtempSync(join(tmpdir(), "arrhessa-"));
  afterEach(() => rmSync(join(folder, "alerts.json"), { force: true }));

  function watched() {
    const sent: string[] = [];
    const held: Record<string, bigint> = { [team]: 500_000_000n, [topup]: 100_000_000n };
    const state = { time: Date.parse("2026-12-21T07:00:00Z"), down: false };
    const make = () =>
      balanceMonitor({
        team,
        topup,
        read: async (address) => held[address]!,
        log: () => {},
        alert: async (text) => {
          if (state.down) throw new Error("offline");
          sent.push(text);
        },
        alertFile: join(folder, "alerts.json"),
        now: () => state.time,
      });
    return { make, sent, held, state };
  }
  const HOUR = 3600_000;

  it("alerts at most once in 6 hours for each wallet, across restarts", async () => {
    const { make, sent, held, state } = watched();
    await make().check();
    expect(sent).toEqual(["Arrhessa: the top-up wallet has 1 MEC, below 1.5 MEC"]);
    state.time += 5 * HOUR;
    held[team] = 50_000_000n;
    await make().check();
    expect(sent.slice(1)).toEqual(["Arrhessa: the team wallet has 0.5 MEC, below 1 MEC"]);
    state.time += HOUR;
    await make().check();
    expect(sent.slice(2)).toEqual(["Arrhessa: the top-up wallet has 1 MEC, below 1.5 MEC"]);
  });

  it("tries again next time when an alert could not be sent", async () => {
    const { make, sent, state } = watched();
    state.down = true;
    const monitor = make();
    await monitor.check();
    state.down = false;
    state.time += HOUR;
    await monitor.check();
    expect(sent).toHaveLength(1);
  });
});
