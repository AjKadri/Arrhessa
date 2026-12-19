// What the create form starts with, in MEC. A rogue run has to stay possible after eight paid
// calls (0.08), so the budget is above that, the day's cap is above the budget, and each API's
// allowance holds half a full budget plus a call. The arithmetic is in the playground tests.
export const DEFAULTS = {
  budget: "0.09",
  bond: "0.05",
  per_call_cap: "0.01",
  daily_cap: "0.10",
  allowance: "0.05",
} as const;
