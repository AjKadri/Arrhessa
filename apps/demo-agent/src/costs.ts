// What the demo agent costs a day, from the hourly balance log.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { formatMec } from "@arrhessa/core";

const file = resolve(process.env.DEMO_AGENT_DIR || ".data/demo-agent", "costs.jsonl");
const rows = readFileSync(file, "utf8")
  .trim()
  .split("\n")
  .map(
    (line) => JSON.parse(line) as { time: string; team: string; settler: string; calls: number },
  );

const days = new Map<string, typeof rows>();
for (const row of rows)
  days.set(row.time.slice(0, 10), [...(days.get(row.time.slice(0, 10)) ?? []), row]);

console.log("day         calls  team wallet change  settler gas");
for (const [day, list] of days) {
  const first = list[0]!;
  const last = list[list.length - 1]!;
  const calls = list.reduce((sum, r) => sum + r.calls, 0);
  const team = BigInt(last.team) - BigInt(first.team);
  const settler = BigInt(first.settler) - BigInt(last.settler);
  console.log(
    `${day}  ${String(calls).padStart(5)}  ${(team < 0n ? "-" : "+") + formatMec(team < 0n ? -team : team)} MEC`.padEnd(
      46,
    ) + `${formatMec(settler < 0n ? 0n : settler)} MEC`,
  );
}
