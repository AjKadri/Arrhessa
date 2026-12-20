// What a run of the agent has really done so far, as steps to show. Nothing here runs on a timer
// of its own: a step is done when the event that ends it has been seen.

/** A wait past this long for the settlement is called out. */
const SETTLE_LIMIT_MS = 180_000;
/** From here on, a wait for an ME ID gets help. */
export const slowMeId = (seconds: number): boolean => seconds >= 240;

export interface Step {
  label: string;
  state: "pending" | "running" | "done" | "failed";
  from?: number | undefined;
  to?: number | undefined;
  note?: string | undefined;
}

export interface RogueState {
  startedAt: number;
  startStrikes: number;
  apis: { payee: string; name: string }[];
  signedAt?: number;
  /** Each API's HTTP status, or 0 if it could not be reached. */
  answered: Record<string, { status: number; at: number }>;
  failed?: { at: number; message: string };
  /** When this browser first saw the settlement. */
  endedAt?: number;
}

export interface RogueEvent {
  type: string;
  time: number;
  passportId: string;
  attributes: Record<string, string>;
  txHash?: string;
}

export interface RogueResult {
  strikes: number;
  refused?: boolean;
  /** Paid to the API from the bond, in base units. */
  paid?: string;
  txHash?: string;
}

const ok = (status: number) => status >= 200 && status < 300;

/** The strike this run caused, with what happened in the same transaction. */
function settlement(
  run: RogueState,
  passportId: string,
  events: RogueEvent[],
): RogueResult | undefined {
  const own = events.filter((e) => e.passportId === passportId);
  const strike = own.find(
    (e) => e.type === "strike" && Number(e.attributes["strikes"]) > run.startStrikes,
  );
  if (!strike) return undefined;
  // The simulation has no transactions, so there it goes by time.
  const together = own.filter((e) =>
    strike.txHash ? e.txHash === strike.txHash : Math.abs(e.time - strike.time) < 5000,
  );
  const paid = together.find((e) => e.type === "slashed")?.attributes["amount"];
  return {
    strikes: Number(strike.attributes["strikes"]),
    ...(together.some((e) => e.type === "refused") && { refused: true }),
    ...(paid && { paid }),
    ...(strike.txHash && { txHash: strike.txHash }),
  };
}

export function rogueProgress(
  run: RogueState,
  passportId: string,
  events: RogueEvent[],
  strikesNow: number,
  feedDown: boolean,
  now: number,
): { steps: Step[]; running: boolean; result?: RogueResult } {
  const { signedAt, failed, apis } = run;
  const answers = apis.map((api) => run.answered[api.payee]);
  const refusedByApi = answers.some((a) => a && !ok(a.status));
  // A failure with no API to blame lands on whatever was running.
  const failure = failed && !refusedByApi ? failed.message : undefined;

  const sign: Step = signedAt
    ? { label: "Signing 2 IOUs", state: "done", from: run.startedAt, to: signedAt }
    : failure
      ? { label: "Signing 2 IOUs", state: "failed", note: failure }
      : { label: "Signing 2 IOUs", state: "running", from: run.startedAt };

  const calls = apis.map((api, i): Step => {
    const label = `${api.name} served`;
    const answer = answers[i];
    if (answer && ok(answer.status)) {
      return { label, state: "done", from: signedAt, to: answer.at };
    }
    if (answer) {
      const note = answer.status
        ? `Not served (${answer.status}), so nothing is owed to it.`
        : "Could not reach it. It may or may not have received the IOU.";
      return { label, state: "failed", from: signedAt, to: answer.at, note };
    }
    if (!signedAt) return { label, state: "pending" };
    return failure
      ? { label, state: "failed", note: failure }
      : { label, state: "running", from: signedAt };
  });

  const label = "Waiting for settlement (about 30 s)";
  const served = answers.every((a) => a && ok(a.status));
  const result = served ? settlement(run, passportId, events) : undefined;
  // With the feed down, the contract's own strike count still says how it ended.
  const counted =
    served && feedDown && strikesNow > run.startStrikes ? { strikes: strikesNow } : undefined;
  const ended = result ?? counted;
  let settle: Step = { label, state: "pending" };
  if (refusedByApi) {
    settle.note = answers.some((a) => a?.status === 0)
      ? "Check the live feed to see what settled."
      : "Nothing was struck: both APIs have to serve. Try again.";
    settle.state = "failed";
  } else if (served) {
    const from = Math.max(...answers.map((a) => a!.at));
    if (ended) settle = { label, state: "done", from, to: run.endedAt ?? now };
    else if (now - from > SETTLE_LIMIT_MS) {
      const note =
        "No refusal has shown after 3 minutes. The APIs may still settle; check the live feed.";
      settle = { label, state: "failed", note };
    } else settle = { label, state: "running", from };
  }

  const steps = [sign, ...calls, settle];
  return {
    steps,
    running: steps.some((s) => s.state === "running"),
    ...(ended && { result: ended }),
  };
}

/**
 * Why there is nothing left to overspend, if there is not. The budget comes first: waiting for
 * midnight does not refill it.
 */
export function rogueBlocked(
  passport: { budget_remaining: string; daily_cap: string; spent_today: string },
  price: bigint,
  /** The two APIs' allowances. */
  allowances: string[] = [],
): string | undefined {
  if (BigInt(passport.budget_remaining) < price) {
    return "This passport's budget is used up, so there's nothing left to overspend. Add funds, or open a new passport.";
  }
  if (BigInt(passport.daily_cap) - BigInt(passport.spent_today) < price) {
    return "Today's limit is used up, so there's nothing left to overspend. Try again after 00:00 UTC, or open a new passport.";
  }
  // Each API is signed just over half of what is left, and that has to fit its allowance.
  const left = BigInt(passport.daily_cap) - BigInt(passport.spent_today);
  const budget = BigInt(passport.budget_remaining);
  const each = ((budget < left ? budget : left) / (2n * price) + 1n) * price;
  if (allowances.some((a) => BigInt(a) < each)) {
    return "This passport holds more than a rogue run can overspend: an API's allowance is too small for it. Make some paid calls first, or open a new passport with the defaults.";
  }
  return undefined;
}

/** The latest strike number this passport's history shows, if it has ever been struck. */
export function rogueStrike(events: RogueEvent[], passportId: string): number | undefined {
  const numbers = events
    .filter((e) => e.type === "strike" && e.passportId === passportId)
    .map((e) => Number(e.attributes["strikes"]));
  return numbers.length ? Math.max(...numbers) : undefined;
}
