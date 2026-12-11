/**
 * Every policy decision of the contract lives here. All are proposed defaults.
 * Nothing in this file is settled until Lane A signs off.
 */
import type { PassportStatus, RefusalReason } from "@arrhessa/core";

// PENDING Lane A sign-off: seq is a per-payee counter starting at 1; seq 0 is rejected.
export const FIRST_SEQ = 1n;

// PENDING Lane A sign-off: these refusals strike (proven equivocation always does).
// Refusals for a revoked or frozen passport do not.
export const STRIKES: Record<RefusalReason, boolean> = {
  over_per_call_cap: true,
  over_daily_cap: true,
  insufficient_budget: true,
  payee_not_allowed: true,
  revoked: false,
  frozen: false,
};

// PENDING Lane A sign-off: 3 strikes freezes.
export const FREEZE_THRESHOLD = 3;

// PENDING Lane A sign-off: strikes count per DID, so a freeze covers all of that DID's
// passports and the DID cannot open a new one. A new wallet does not reset them.
export const isFrozenDid = (didStrikes: number): boolean => didStrikes >= FREEZE_THRESHOLD;

// PENDING Lane A sign-off: for 10 minutes after revoke, settles pay normally.
export const REVOKE_GRACE_SECONDS = 600;

// PENDING Lane A sign-off: the daily cap is per UTC day of block time, counted at settlement.
export const dayOf = (blockTime: number): number => Math.floor(blockTime / 86_400);

// PENDING Lane A sign-off: equivocation also pays the reporter 10% of the bond.
export const REPORTER_REWARD_PERCENT = 10n;

const min = (a: bigint, b: bigint) => (a < b ? a : b);

// PENDING Lane A sign-off: slash the unpaid amount from the bond to the payee, up to what is
// left. The caller then marks the IOU settled in full, so it can never be slashed twice and
// any shortfall is written off.
export const slashAmount = (unpaid: bigint, bond: bigint): bigint => min(unpaid, bond);

// PENDING Lane A sign-off: the reward is a share of the bond before the slash, and the payee
// is paid first.
export const reporterReward = (bondBefore: bigint, bondAfterSlash: bigint): bigint =>
  min((bondBefore * REPORTER_REWARD_PERCENT) / 100n, bondAfterSlash);

// PENDING Lane A sign-off: the allowance is the unsettled credit one payee may extend. It is
// not held back from the vault, and settle does not enforce it: the API does before serving.
export const withinAllowance = (unsettled: bigint, allowance: bigint): boolean =>
  unsettled <= allowance;

export interface SettleContext {
  status: PassportStatus;
  revokedAt: number | undefined;
  now: number;
  payeeAllowed: boolean;
  deltaAmount: bigint;
  deltaSeq: bigint;
  perCallCap: bigint;
  dailyCap: bigint;
  spentToday: bigint;
  budget: bigint;
}

// PENDING Lane A sign-off: the checks and their order. The first one that fails is the reason.
export function refusalReason(c: SettleContext): RefusalReason | undefined {
  if (c.status === "frozen") return "frozen";
  if (c.status === "revoked" && c.now > (c.revokedAt ?? 0) + REVOKE_GRACE_SECONDS) {
    return "revoked";
  }
  if (!c.payeeAllowed) return "payee_not_allowed";
  if (c.deltaAmount > c.deltaSeq * c.perCallCap) return "over_per_call_cap";
  if (c.spentToday + c.deltaAmount > c.dailyCap) return "over_daily_cap";
  if (c.deltaAmount > c.budget) return "insufficient_budget";
  return undefined;
}
