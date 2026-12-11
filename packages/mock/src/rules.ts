/**
 * Every policy decision of the contract lives here. All are proposed defaults.
 * Nothing in this file is settled until Lane A signs off.
 */
import type { RefusalReason } from "@arrhessa/core";

// PENDING Lane A sign-off: seq is a per-payee counter starting at 1; seq 0 is rejected.
export const FIRST_SEQ = 1n;

// PENDING Lane A sign-off: 3 strikes freezes.
export const FREEZE_THRESHOLD = 3;

// PENDING Lane A sign-off: strikes count per DID, so a freeze covers all of that DID's
// passports and the DID cannot open a new one. A new wallet does not reset them.
export const isFrozenDid = (didStrikes: number): boolean => didStrikes >= FREEZE_THRESHOLD;

// PENDING Lane A sign-off: after a revoke or a freeze there are 10 minutes in which settles are
// still processed normally, so APIs can collect what they already earned. The contract cannot
// tell when an IOU was signed, so this also covers ones signed during the grace period.
export const GRACE_SECONDS = 600;

const graceOver = (since: number | undefined, now: number): boolean =>
  since !== undefined && now > since + GRACE_SECONDS;

// PENDING Lane A sign-off: the owner may withdraw only after revoking, once the grace period of
// the revoke and of any freeze is over.
export const canWithdraw = (
  revokedAt: number | undefined,
  frozenAt: number | undefined,
  now: number,
): boolean => graceOver(revokedAt, now) && (frozenAt === undefined || graceOver(frozenAt, now));

// PENDING Lane A sign-off: the daily cap is per UTC day of block time, counted at settlement.
export const dayOf = (blockTime: number): number => Math.floor(blockTime / 86_400);

// PENDING Lane A sign-off: equivocation also pays the reporter 10% of the bond.
export const REPORTER_REWARD_PERCENT = 10n;

const min = (a: bigint, b: bigint) => (a < b ? a : b);

// PENDING Lane A sign-off: one settlement takes at most the payee's allowance from the bond,
// and never more than the bond left. The caller closes the IOU, so it cannot be slashed twice
// and any shortfall is written off. Without the allowance limit, a stolen key could jump seq
// and hand the whole bond to a listed payee in one IOU.
export const slashAmount = (unpaid: bigint, bond: bigint, allowance: bigint): bigint =>
  min(min(unpaid, allowance), bond);

// PENDING Lane A sign-off: once frozen the bond pays nothing more, not even in the grace period,
// so a stolen key cannot keep draining it. The settlement that causes the freeze still slashes.
export const bondPayable = (frozenAt: number | undefined): boolean => frozenAt === undefined;

/** The most the calls between two seqs may add up to. */
export const capped = (delta: bigint, deltaSeq: bigint, perCallCap: bigint): bigint =>
  min(delta, deltaSeq > 0n ? deltaSeq * perCallCap : 0n);

// PENDING Lane A sign-off: the reward is a share of the bond before the slash, the payee is paid
// first, and it is paid once per passport and only for a listed payee. Otherwise the holder of a
// stolen key could report their own equivocations and collect the bond piece by piece.
export const reporterReward = (bondBefore: bigint, bondAfterSlash: bigint): bigint =>
  min((bondBefore * REPORTER_REWARD_PERCENT) / 100n, bondAfterSlash);

// PENDING Lane A sign-off: the allowance is the unsettled credit one payee may extend. It is
// not held back from the vault, and settle does not enforce it: the API does before serving.
export const withinAllowance = (unsettled: bigint, allowance: bigint): boolean =>
  unsettled <= allowance;

export interface SettleContext {
  revokedAt: number | undefined;
  frozenAt: number | undefined;
  now: number;
  payeeAllowed: boolean;
  deltaAmount: bigint;
  deltaSeq: bigint;
  perCallCap: bigint;
  dailyCap: bigint;
  spentToday: bigint;
  budget: bigint;
}

export interface SettleOutcome {
  refusal?: RefusalReason;
  /** Paid to the payee from the budget. */
  pay: bigint;
  /** Owed to the payee from the bond, before limiting to what is left. */
  slash: bigint;
  strike: boolean;
  /** Mark the IOU as dealt with, so it can never be processed again. */
  close: boolean;
}

// PENDING Lane A sign-off: what a settle does.
export function decideSettle(c: SettleContext): SettleOutcome {
  const rejected = { pay: 0n, slash: 0n, strike: false, close: false };
  if (graceOver(c.frozenAt, c.now)) return { ...rejected, refusal: "frozen" };
  if (graceOver(c.revokedAt, c.now)) return { ...rejected, refusal: "revoked" };

  const struck = { pay: 0n, slash: 0n, strike: true, close: true };
  // An unlisted payee gets nothing, not even from the bond.
  if (!c.payeeAllowed) return { ...struck, refusal: "payee_not_allowed" };

  // Over the per-call cap, only (seq difference × cap) is owed.
  const owed = capped(c.deltaAmount, c.deltaSeq, c.perCallCap);
  // What the vault cannot or may not pay comes out of the bond.
  const slash = bondPayable(c.frozenAt) ? owed : 0n;
  if (c.spentToday + owed > c.dailyCap) {
    return { ...struck, slash, refusal: "over_daily_cap" };
  }
  if (owed > c.budget) return { ...struck, slash, refusal: "insufficient_budget" };
  if (owed < c.deltaAmount) return { ...struck, pay: owed, refusal: "over_per_call_cap" };
  return { pay: owed, slash: 0n, strike: false, close: true };
}
