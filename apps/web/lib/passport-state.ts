// What to show for a passport, worked out from the contract's view of it and the activity feed.
import { ChainUnreachable, type Passport } from "@arrhessa/core";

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

/**
 * Which of Revoke and Withdraw to offer. Withdraw waits for the feed to say when it opens, but
 * never for good: if the feed is down, or stays silent, the contract is left to decide.
 */
export function exitButtons(
  view: PassportView,
  wait: number,
  { feedDown, waitedLong }: { feedDown: boolean; waitedLong: boolean },
): { revoke: boolean; withdraw: "hidden" | "disabled" | "open" } {
  const revoke = !view.revoked;
  // A frozen passport's status hides a revoke, so without the feed it may or may not be one.
  const maybeRevoked = view.screen === "frozen" && feedDown;
  if (!view.revoked && !maybeRevoked) return { revoke, withdraw: "hidden" };
  const unknown = view.revoked && view.opensAt === undefined && !feedDown && !waitedLong;
  return { revoke, withdraw: wait > 0 || unknown ? "disabled" : "open" };
}

/**
 * How a transaction ended. One the chain has not shown yet may still land, so it is never
 * reported as failed: a retry could then pay twice.
 */
export function txOutcome(
  sent: boolean,
  landed: boolean,
  error: unknown,
): "confirmed" | "failed" | "unsure" {
  if (sent || landed) return "confirmed";
  return error instanceof ChainUnreachable ? "unsure" : "failed";
}

/** How much of the daily cap is used, for the bar. */
export function usedPercent(spent: string, cap: string): number {
  if (BigInt(cap) === 0n) return 100;
  const percent = Number((BigInt(spent) * 100n) / BigInt(cap));
  return Math.min(100, percent);
}

const month = new Intl.DateTimeFormat("en-US", { month: "short", timeZone: "UTC" });

/** "Dec 17, 14:24 UTC", the zone the chain and the run records use. */
export function dateTime(time: number): string {
  const d = new Date(time);
  const two = (n: number) => String(n).padStart(2, "0");
  return `${month.format(d)} ${d.getUTCDate()}, ${two(d.getUTCHours())}:${two(d.getUTCMinutes())} UTC`;
}
