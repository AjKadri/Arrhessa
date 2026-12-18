// What to show for a passport, worked out from the contract's view of it and the activity feed.
import type { Passport } from "@arrhessa/core";

/** The contract's wait after a revoke, and after a freeze, before a withdraw. */
const GRACE_MS = 600_000;

export interface Seen {
  type: string;
  time: number;
  passportId: string;
  attributes: Record<string, string>;
}

export interface PassportView {
  screen: "active" | "revoked" | "frozen" | "withdrawn";
  revoked: boolean;
  /** When withdraw opens, in milliseconds. Absent when the feed has not shown the revoke. */
  opensAt?: number;
}

/**
 * A frozen passport's status hides whether it was also revoked, and the passport carries no
 * revoke time, so both come from the feed.
 */
export function passportView(passport: Passport, events: Seen[]): PassportView {
  const own = (type: string) =>
    events.find((e) => e.type === type && e.passportId === passport.passport_id);
  const revoke = own("revoked");
  const withdrawn = own("withdrawn") !== undefined;
  const revoked = passport.status === "revoked" || revoke !== undefined || withdrawn;
  if (withdrawn || (revoked && passport.budget_remaining === "0" && passport.bond === "0")) {
    return { screen: "withdrawn", revoked: true };
  }
  const screen = passport.status;
  if (!revoke) return { screen, revoked };

  const after = Number(revoke.attributes["withdraw_after"]);
  let opensAt = after ? after * 1000 : revoke.time + GRACE_MS;
  if (screen === "frozen") {
    for (const e of events) {
      if (e.type === "frozen" && e.attributes["owner_did"] === passport.owner_did) {
        opensAt = Math.max(opensAt, e.time + GRACE_MS);
      }
    }
  }
  return { screen, revoked, opensAt };
}

/** How much of the daily cap is used, for the bar. */
export function usedPercent(spent: string, cap: string): number {
  if (BigInt(cap) === 0n) return 100;
  const percent = Number((BigInt(spent) * 100n) / BigInt(cap));
  return Math.min(100, percent);
}

const month = new Intl.DateTimeFormat("en-US", { month: "short" });

/** "Dec 17, 14:24", in the reader's time zone. */
export function dateTime(time: number): string {
  const d = new Date(time);
  const two = (n: number) => String(n).padStart(2, "0");
  return `${month.format(d)} ${d.getDate()}, ${two(d.getHours())}:${two(d.getMinutes())}`;
}
