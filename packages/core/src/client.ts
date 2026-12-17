// Messages, responses and events of spec/contract-api.json, in their JSON shapes.
// packages/mock implements ContractClient now; packages/chain will implement it later.

export interface PayeeAllowance {
  payee: string;
  allowance: string;
}

export interface SignedIou {
  passport_id: string;
  payee: string;
  cumulative_amount: string;
  seq: string;
  signature: string;
}

export type ExecuteMsg =
  | {
      create_passport: {
        agent_pubkey: string;
        budget: string;
        bond: string;
        per_call_cap: string;
        daily_cap: string;
        allowed: PayeeAllowance[];
      };
    }
  | { deposit: { passport_id: string; target: "budget" | "bond" } }
  | { set_caps: { passport_id: string; per_call_cap: string; daily_cap: string } }
  | { set_allowed: { passport_id: string; allowed: PayeeAllowance[] } }
  | { revoke: { passport_id: string } }
  | { withdraw: { passport_id: string } }
  | { settle: { iou: SignedIou } }
  | { report_equivocation: { first: SignedIou; second: SignedIou } };

export type PassportStatus = "active" | "revoked" | "frozen";

export type RefusalReason =
  | "over_per_call_cap"
  | "over_daily_cap"
  | "insufficient_budget"
  | "payee_not_allowed"
  | "revoked"
  | "frozen";

export interface Passport {
  passport_id: string;
  owner: string;
  owner_did: string;
  kyc_level: string;
  agent_pubkey: string;
  status: PassportStatus;
  budget_remaining: string;
  bond: string;
  per_call_cap: string;
  daily_cap: string;
  spent_today: string;
  allowed: PayeeAllowance[];
  strikes: number;
}

export interface VerifyResponse {
  passport: Passport;
  payee_allowed: boolean;
  payee_allowance: string;
  settled_cumulative: string;
  settled_seq: string;
}

export interface PassportByDidResponse {
  did: string;
  strikes: number;
  passports: Passport[];
}

type Event<T extends string, K extends string> = { type: T; attributes: Record<K, string> };

export type ContractEvent =
  | Event<
      "settled",
      "passport_id" | "payee" | "seq" | "cumulative_amount" | "paid" | "budget_remaining"
    >
  | Event<"refused", "passport_id" | "payee" | "seq" | "cumulative_amount" | "reason">
  | Event<"strike", "passport_id" | "owner_did" | "reason" | "strikes">
  | Event<"slashed", "passport_id" | "owner_did" | "payee" | "amount" | "bond_remaining">
  | Event<"frozen", "passport_id" | "owner_did" | "strikes">
  | Event<"withdrawn", "passport_id" | "owner" | "budget" | "bond">
  | Event<
      "passport_created",
      "passport_id" | "owner" | "owner_did" | "kyc_level" | "budget" | "bond"
    >
  | Event<"revoked", "passport_id" | "owner" | "withdraw_after">;

/** A connection to the passport contract, bound to one sender. */
export interface ContractClient {
  /** Rejects if the message fails, leaving state unchanged. A refused settle resolves. */
  execute(msg: ExecuteMsg, funds?: bigint): Promise<{ events: ContractEvent[]; txHash?: string }>;
  verify(passportId: string, payee: string): Promise<VerifyResponse>;
  passport(passportId: string): Promise<Passport>;
  passportByDid(did: string): Promise<PassportByDidResponse>;
}
