import {
  assertUint,
  U128_MAX,
  U64_MAX,
  verify,
  type ContractClient,
  type ContractEvent,
  type ExecuteMsg,
  type Passport,
  type PassportByDidResponse,
  type PayeeAllowance,
  type SignedIou,
  type VerifyResponse,
} from "@arrhessa/core";
import * as rules from "./rules.ts";

export interface Identity {
  did: string;
  kycLevel: string;
}

export interface MockOptions {
  chainId: string;
  contract: string;
  /** Block time in seconds. */
  startTime?: number;
  /** Real block time, for a long-running server. Without it time moves only by advance(). */
  clock?: () => number;
}

interface Settled {
  seq: bigint;
  cumulative: bigint;
}

interface State {
  id: bigint;
  owner: string;
  ownerDid: string;
  kycLevel: string;
  agentPubkey: string;
  revokedAt: number | undefined;
  budget: bigint;
  bond: bigint;
  perCallCap: bigint;
  dailyCap: bigint;
  day: number;
  spent: bigint;
  allowed: Map<string, bigint>;
  settled: Map<string, Settled>;
  reported: Set<string>;
  rewardPaid: boolean;
}

interface Iou {
  payee: string;
  seq: bigint;
  cumulative: bigint;
}

function uint(name: string, text: string, max: bigint = U128_MAX): bigint {
  if (!/^(0|[1-9][0-9]{0,38})$/.test(text)) throw new Error(`${name} is not a decimal integer`);
  const value = BigInt(text);
  assertUint(name, value, max);
  return value;
}

const base64 = (text: string) => new Uint8Array(Buffer.from(text, "base64"));

function allowanceMap(list: PayeeAllowance[]): Map<string, bigint> {
  const map = new Map(list.map((a) => [a.payee, uint("allowance", a.allowance)]));
  if (map.size !== list.length) throw new Error("a payee is listed twice");
  return map;
}

/**
 * In-memory passport contract with a bank ledger and a settable block clock.
 * Every handler does all its checks before it changes anything.
 */
export class MockContract {
  private time: number;
  private readonly options: MockOptions;
  private readonly identities = new Map<string, Identity>();
  private readonly balances = new Map<string, bigint>();
  private readonly passports = new Map<string, State>();
  private readonly strikes = new Map<string, number>();
  private readonly frozenAt = new Map<string, number>();
  private held = 0n;

  constructor(options: MockOptions) {
    this.options = options;
    this.time = options.startTime ?? Math.floor(Date.now() / 1000);
  }

  // ---- test controls: the chain around the contract ----

  now(): number {
    return this.options.clock?.() ?? this.time;
  }

  advance(seconds: number): void {
    if (this.options.clock || !Number.isInteger(seconds) || seconds < 0)
      throw new Error("time only moves forward");
    this.time += seconds;
  }

  register(address: string, identity: Identity): void {
    this.identities.set(address, identity);
  }

  fund(address: string, amount: bigint): void {
    this.balances.set(address, this.balanceOf(address) + amount);
  }

  balanceOf(address: string): bigint {
    return this.balances.get(address) ?? 0n;
  }

  contractBalance(): bigint {
    return this.held;
  }

  /** A client that sends as `sender`. */
  as(sender: string): ContractClient {
    return {
      execute: async (msg, funds = 0n) => ({ events: this.execute(sender, msg, funds) }),
      verify: async (passportId, payee) => this.verifyQuery(passportId, payee),
      passport: async (passportId) => this.view(this.get(passportId)),
      passportByDid: async (did) => this.byDid(did),
    };
  }

  // ---- persistence ----

  /** The whole state as text. */
  snapshot(): string {
    const { identities, balances, passports, strikes, frozenAt, held } = this;
    return JSON.stringify(
      { identities, balances, passports, strikes, frozenAt, held },
      (_key, value: unknown) => {
        if (typeof value === "bigint") return { $big: value.toString() };
        if (value instanceof Map) return { $map: [...value] };
        if (value instanceof Set) return { $set: [...value] };
        return value;
      },
    );
  }

  /** Loads a snapshot() into this contract. */
  restore(snapshot: string): void {
    const saved = JSON.parse(snapshot, (_key, value) => {
      if (value?.$big !== undefined) return BigInt(value.$big);
      if (value?.$map) return new Map(value.$map);
      if (value?.$set) return new Set(value.$set);
      return value;
    }) as Record<"identities" | "balances" | "passports" | "strikes" | "frozenAt", never> & {
      held: bigint;
    };
    for (const name of ["identities", "balances", "passports", "strikes", "frozenAt"] as const) {
      const target = this[name] as Map<string, unknown>;
      target.clear();
      for (const [key, value] of saved[name] as Map<string, unknown>) target.set(key, value);
    }
    this.held = saved.held;
  }

  // ---- queries ----

  private get(passportId: string): State {
    const state = this.passports.get(passportId);
    if (!state) throw new Error(`no passport ${passportId}`);
    return state;
  }

  private didStrikes(did: string): number {
    return this.strikes.get(did) ?? 0;
  }

  private status(p: State): Passport["status"] {
    if (rules.isFrozenDid(this.didStrikes(p.ownerDid))) return "frozen";
    return p.revokedAt === undefined ? "active" : "revoked";
  }

  private spentToday(p: State): bigint {
    return p.day === rules.dayOf(this.now()) ? p.spent : 0n;
  }

  private view(p: State): Passport {
    return {
      passport_id: p.id.toString(),
      owner: p.owner,
      owner_did: p.ownerDid,
      kyc_level: p.kycLevel,
      agent_pubkey: p.agentPubkey,
      status: this.status(p),
      budget_remaining: p.budget.toString(),
      bond: p.bond.toString(),
      per_call_cap: p.perCallCap.toString(),
      daily_cap: p.dailyCap.toString(),
      spent_today: this.spentToday(p).toString(),
      allowed: [...p.allowed].map(([payee, a]) => ({ payee, allowance: a.toString() })),
      strikes: this.didStrikes(p.ownerDid),
    };
  }

  private verifyQuery(passportId: string, payee: string): VerifyResponse {
    const p = this.get(passportId);
    const settled = p.settled.get(payee);
    return {
      passport: this.view(p),
      payee_allowed: p.allowed.has(payee),
      payee_allowance: (p.allowed.get(payee) ?? 0n).toString(),
      settled_cumulative: (settled?.cumulative ?? 0n).toString(),
      settled_seq: (settled?.seq ?? 0n).toString(),
    };
  }

  private byDid(did: string): PassportByDidResponse {
    const passports = [...this.passports.values()].filter((p) => p.ownerDid === did);
    return { did, strikes: this.didStrikes(did), passports: passports.map((p) => this.view(p)) };
  }

  // ---- execute ----

  private execute(sender: string, msg: ExecuteMsg, funds: bigint): ContractEvent[] {
    assertUint("funds", funds, U128_MAX);
    const takesFunds = "create_passport" in msg || "deposit" in msg;
    if (!takesFunds && funds !== 0n) throw new Error("this message takes no funds");
    if (funds > this.balanceOf(sender)) throw new Error("insufficient funds");

    if ("create_passport" in msg) return this.create(sender, msg.create_passport, funds);
    else if ("deposit" in msg) {
      const { passport_id, target } = msg.deposit;
      const p = this.get(passport_id);
      if (target !== "budget" && target !== "bond") throw new Error("unknown deposit target");
      this.take(sender, funds);
      p[target] += funds;
    } else if ("set_caps" in msg) {
      const { passport_id, per_call_cap, daily_cap } = msg.set_caps;
      const p = this.owned(sender, passport_id);
      const perCall = uint("per_call_cap", per_call_cap);
      p.dailyCap = uint("daily_cap", daily_cap);
      p.perCallCap = perCall;
    } else if ("set_allowed" in msg) {
      this.owned(sender, msg.set_allowed.passport_id).allowed = allowanceMap(
        msg.set_allowed.allowed,
      );
    } else if ("revoke" in msg) {
      const p = this.owned(sender, msg.revoke.passport_id);
      // A second revoke must not restart the grace period.
      const first = p.revokedAt === undefined;
      p.revokedAt ??= this.now();
      // The contract refuses a second revoke; the mock ignores it, and says nothing.
      if (!first) return [];
      return [
        {
          type: "revoked",
          attributes: {
            passport_id: p.id.toString(),
            owner: sender,
            withdraw_after: String(p.revokedAt + rules.GRACE_SECONDS),
          },
        },
      ];
    } else if ("withdraw" in msg) return this.withdraw(sender, msg.withdraw.passport_id);
    else if ("settle" in msg) return this.settle(msg.settle.iou);
    else if ("report_equivocation" in msg) {
      const { first, second } = msg.report_equivocation;
      return this.equivocation(sender, first, second);
    } else throw new Error("unknown message");
    return [];
  }

  private owned(sender: string, passportId: string): State {
    const p = this.get(passportId);
    if (p.owner !== sender) throw new Error("only the owner may do this");
    return p;
  }

  private create(
    sender: string,
    m: Extract<ExecuteMsg, { create_passport: unknown }>["create_passport"],
    funds: bigint,
  ): ContractEvent[] {
    const identity = this.identities.get(sender);
    if (!identity) throw new Error("sender has no ME ID");
    if (rules.isFrozenDid(this.didStrikes(identity.did))) throw new Error("this DID is frozen");
    const budget = uint("budget", m.budget);
    const bond = uint("bond", m.bond);
    if (funds !== budget + bond) throw new Error("funds must equal budget + bond");
    if (base64(m.agent_pubkey).length !== 33) throw new Error("agent_pubkey must be 33 bytes");
    const state: State = {
      id: BigInt(this.passports.size + 1),
      owner: sender,
      ownerDid: identity.did,
      kycLevel: identity.kycLevel,
      agentPubkey: m.agent_pubkey,
      revokedAt: undefined,
      budget,
      bond,
      perCallCap: uint("per_call_cap", m.per_call_cap),
      dailyCap: uint("daily_cap", m.daily_cap),
      day: rules.dayOf(this.now()),
      spent: 0n,
      allowed: allowanceMap(m.allowed),
      settled: new Map(),
      reported: new Set(),
      rewardPaid: false,
    };
    this.take(sender, funds);
    this.passports.set(state.id.toString(), state);
    return [
      {
        type: "passport_created",
        attributes: {
          passport_id: state.id.toString(),
          owner: sender,
          owner_did: state.ownerDid,
          kyc_level: state.kycLevel,
          budget: budget.toString(),
          bond: bond.toString(),
        },
      },
    ];
  }

  private take(from: string, amount: bigint): void {
    this.balances.set(from, this.balanceOf(from) - amount);
    this.held += amount;
  }

  private pay(to: string, amount: bigint): void {
    this.held -= amount;
    this.fund(to, amount);
  }

  /** Parses an IOU and checks the agent's signature on it. */
  private checkIou(p: State, iou: SignedIou): Iou {
    const seq = uint("seq", iou.seq, U64_MAX);
    const cumulative = uint("cumulative_amount", iou.cumulative_amount);
    const fields = {
      chainId: this.options.chainId,
      contract: this.options.contract,
      passportId: p.id,
      payee: iou.payee,
      cumulativeAmount: cumulative,
      seq,
    };
    if (!verify(fields, base64(iou.signature), base64(p.agentPubkey))) {
      throw new Error("bad signature");
    }
    if (seq < rules.FIRST_SEQ) throw new Error("seq starts at 1");
    return { payee: iou.payee, seq, cumulative };
  }

  private settle(signed: SignedIou): ContractEvent[] {
    const p = this.get(signed.passport_id);
    const iou = this.checkIou(p, signed);
    const last = p.settled.get(iou.payee) ?? { seq: 0n, cumulative: 0n };
    // Already settled: resubmitting is harmless.
    if (iou.seq <= last.seq) return [];
    const delta = iou.cumulative - last.cumulative;
    if (delta < 0n) throw new Error("cumulative_amount went backwards");

    const spentToday = this.spentToday(p);
    const outcome = rules.decideSettle({
      revokedAt: p.revokedAt,
      frozenAt: this.frozenAt.get(p.ownerDid),
      now: this.now(),
      payeeAllowed: p.allowed.has(iou.payee),
      deltaAmount: delta,
      deltaSeq: iou.seq - last.seq,
      perCallCap: p.perCallCap,
      dailyCap: p.dailyCap,
      spentToday,
      budget: p.budget,
    });
    const { refusal, pay } = outcome;
    const ids = { passport_id: p.id.toString(), payee: iou.payee };
    const amounts = { seq: iou.seq.toString(), cumulative_amount: iou.cumulative.toString() };
    if (outcome.close) p.settled.set(iou.payee, { seq: iou.seq, cumulative: iou.cumulative });

    const events: ContractEvent[] = [];
    if (refusal === undefined || pay > 0n) {
      p.budget -= pay;
      p.day = rules.dayOf(this.now());
      p.spent = spentToday + pay;
      this.pay(iou.payee, pay);
      events.push({
        type: "settled",
        attributes: {
          ...ids,
          ...amounts,
          paid: pay.toString(),
          budget_remaining: p.budget.toString(),
        },
      });
    }
    if (refusal !== undefined) {
      events.push({ type: "refused", attributes: { ...ids, ...amounts, reason: refusal } });
    }
    if (refusal !== undefined && outcome.strike) {
      const struck = this.strike(p, refusal);
      events.push(...struck);
      events.push(
        ...this.slash(
          p,
          iou.payee,
          rules.slashAmount(outcome.slash, p.bond, p.allowed.get(iou.payee) ?? 0n),
        ),
      );
      // Only the strike that reaches the threshold freezes.
      if (struck.length > 0) events.push(...this.frozenEvents(p));
    }
    return events;
  }

  private withdraw(sender: string, passportId: string): ContractEvent[] {
    const p = this.owned(sender, passportId);
    if (!rules.canWithdraw(p.revokedAt, this.frozenAt.get(p.ownerDid), this.now())) {
      throw new Error("withdraw needs a revoke and the end of the grace period");
    }
    const { budget, bond } = p;
    if (budget + bond === 0n) throw new Error("nothing to withdraw");
    p.budget = 0n;
    p.bond = 0n;
    this.pay(p.owner, budget + bond);
    return [
      {
        type: "withdrawn",
        attributes: {
          passport_id: p.id.toString(),
          owner: p.owner,
          budget: budget.toString(),
          bond: bond.toString(),
        },
      },
    ];
  }

  private equivocation(reporter: string, a: SignedIou, b: SignedIou): ContractEvent[] {
    const p = this.get(a.passport_id);
    const first = this.checkIou(p, a);
    const second = this.checkIou(p, b);
    if (
      b.passport_id !== a.passport_id ||
      first.payee !== second.payee ||
      first.seq !== second.seq ||
      first.cumulative === second.cumulative
    ) {
      throw new Error("not an equivocation");
    }
    const key = JSON.stringify([first.payee, first.seq.toString()]);
    if (p.reported.has(key)) throw new Error("already reported");

    const last = p.settled.get(first.payee) ?? { seq: 0n, cumulative: 0n };
    const highest = first.cumulative > second.cumulative ? first.cumulative : second.cumulative;
    const listed = p.allowed.has(first.payee);
    const unpaid = highest > last.cumulative ? highest - last.cumulative : 0n;
    const owed = listed ? rules.capped(unpaid, first.seq - last.seq, p.perCallCap) : 0n;
    const bondBefore = p.bond;
    // Read before this report's own strike, so the report that causes a freeze still pays.
    const payable = rules.bondPayable(this.frozenAt.get(p.ownerDid));
    const slash = payable
      ? rules.slashAmount(owed, bondBefore, p.allowed.get(first.payee) ?? 0n)
      : 0n;
    const reward =
      payable && listed && !p.rewardPaid
        ? rules.reporterReward(bondBefore, bondBefore - slash)
        : 0n;
    if (reward > 0n) p.rewardPaid = true;

    p.reported.add(key);
    p.settled.set(first.payee, {
      seq: first.seq > last.seq ? first.seq : last.seq,
      cumulative: highest > last.cumulative ? highest : last.cumulative,
    });
    const struck = this.strike(p, "equivocation");
    const events: ContractEvent[] = [...struck];
    events.push(...this.slash(p, first.payee, slash));
    events.push(...this.slash(p, reporter, reward));
    if (struck.length > 0) events.push(...this.frozenEvents(p));
    return events;
  }

  /** A frozen DID takes no more strikes: the count stays at the one that froze it. */
  private strike(p: State, reason: string): ContractEvent[] {
    if (this.frozenAt.has(p.ownerDid)) return [];
    const count = this.didStrikes(p.ownerDid) + 1;
    this.strikes.set(p.ownerDid, count);
    if (rules.isFrozenDid(count) && !this.frozenAt.has(p.ownerDid)) {
      this.frozenAt.set(p.ownerDid, this.now());
    }
    return [
      {
        type: "strike",
        attributes: {
          passport_id: p.id.toString(),
          owner_did: p.ownerDid,
          reason,
          strikes: String(count),
        },
      },
    ];
  }

  private slash(p: State, payee: string, amount: bigint): ContractEvent[] {
    if (amount === 0n) return [];
    p.bond -= amount;
    this.pay(payee, amount);
    return [
      {
        type: "slashed",
        attributes: {
          passport_id: p.id.toString(),
          owner_did: p.ownerDid,
          payee,
          amount: amount.toString(),
          bond_remaining: p.bond.toString(),
        },
      },
    ];
  }

  /** Emitted once, by the strike that reaches the threshold. */
  private frozenEvents(p: State): ContractEvent[] {
    const strikes = this.didStrikes(p.ownerDid);
    if (strikes !== rules.FREEZE_THRESHOLD) return [];
    return [
      {
        type: "frozen",
        attributes: {
          passport_id: p.id.toString(),
          owner_did: p.ownerDid,
          strikes: String(strikes),
        },
      },
    ];
  }
}
