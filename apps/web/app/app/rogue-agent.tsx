"use client";

import { useEffect, useRef, useState } from "react";
import { explorerTxUrl } from "@arrhessa/chain";
import { formatMec, type Passport } from "@arrhessa/core";
import { rules } from "@arrhessa/mock";
import { RogueImpossible, rogueRun } from "@arrhessa/sdk";
import { API_URL } from "../../lib/config.ts";
import { store } from "../../lib/agent-store.ts";
import { rogueBlocked, rogueProgress, rogueStrike, type RogueState } from "../../lib/agent-run.ts";
import { contractClient, contractIds } from "../../lib/contract.ts";
import { load, save } from "../../lib/db.ts";
import type { LiveView } from "../../lib/state-note.tsx";
import { StepList, useNow } from "./step-list.tsx";
import type { Api } from "./try-call.tsx";

/** The rogue run: its warning and button, its progress, and afterwards what it did. */
export function RogueAgent({
  passport,
  allowed,
  view,
  locked,
  onRunning,
}: {
  passport: Passport;
  allowed: Api[];
  view: LiveView;
  /** The agent is busy with something else. */
  locked: boolean;
  onRunning: (running: boolean) => void;
}) {
  const [run, setRun] = useState<RogueState>();
  const inFlight = useRef(false);
  // The saved run had already ended when this page loaded, so only its outcome is left to say.
  const [earlier, setEarlier] = useState(false);
  // Kept once both APIs have served, so a reload still shows the wait for settlement.
  const saved = `rogue ${passport.agent_pubkey}`;
  useEffect(() => {
    void load<RogueState>(saved).then((found) => {
      if (!found) return;
      setRun((now) => now ?? found);
      if (found.endedAt) setEarlier(true);
    });
  }, [saved]);

  const id = passport.passport_id;
  const [waiting, setWaiting] = useState(false);
  const now = useNow(waiting);
  const active = view.screen === "active";
  // A passport that can no longer pay has no such box, so there the earlier run stays up.
  const past = earlier && active;
  const progress =
    run && !past
      ? rogueProgress(run, id, view.events, passport.strikes, view.feedDown, now)
      : undefined;
  const running = progress?.running ?? false;
  useEffect(() => {
    setWaiting(running);
    onRunning(running);
  }, [running, onRunning]);

  const ended = progress?.result !== undefined;
  useEffect(() => {
    if (!ended || !run || run.endedAt) return;
    const done = { ...run, endedAt: Date.now() };
    setRun(done);
    void save(saved, done);
  }, [ended, run, saved]);

  async function start() {
    if (inFlight.current) return;
    inFlight.current = true;
    setEarlier(false);
    let state: RogueState = {
      startedAt: Date.now(),
      startStrikes: passport.strikes,
      apis: allowed.slice(0, 2).map(({ payee, name }) => ({ payee, name })),
      answered: {},
    };
    const update = (change: Partial<RogueState>) => {
      state = { ...state, ...change };
      setRun(state);
    };
    update({});
    try {
      const key = await load<Uint8Array>(`agent-key ${passport.agent_pubkey}`);
      if (!key) throw new Error("This passport's agent key is not in this browser.");
      await rogueRun({
        client: contractClient(),
        passportId: id,
        chain: await contractIds(),
        agentKey: key,
        store,
        price: BigInt(allowed[0]!.price),
        calls: [allowed[0]!, allowed[1]!].map((api) => ({
          url: `${API_URL}${api.path}`,
          payee: api.payee,
          body: { text: "A strike on the owner's ME ID makes overspending costly.", to: "French" },
        })) as [never, never],
        onStep: (step) => {
          if (step.type === "signed") return update({ signedAt: Date.now() });
          const answer = { status: step.status, at: Date.now() };
          update({ answered: { ...state.answered, [step.payee]: answer } });
        },
      });
      if (Object.values(state.answered).every((a) => a.status >= 200 && a.status < 300)) {
        await save(saved, state);
      }
    } catch (error) {
      const message = (error as Error).message;
      update({
        failed: {
          at: Date.now(),
          message:
            error instanceof RogueImpossible
              ? `The rogue run did not start: ${message}.`
              : `Stopped: ${message}`,
        },
      });
    }
    inFlight.current = false;
  }

  const struck = rogueStrike(view.events, id);
  const done = !running && (past || struck !== undefined || progress?.result !== undefined);
  const left = rules.FREEZE_THRESHOLD - passport.strikes;
  const result = progress?.result;
  // While a run is under way its own steps say what is happening.
  const blocked =
    !running && !done && allowed.length > 0
      ? rogueBlocked(
          passport,
          BigInt(allowed[0]!.price),
          allowed
            .slice(0, 2)
            .map((api) => passport.allowed.find((a) => a.payee === api.payee)?.allowance ?? "0"),
        )
      : undefined;
  return (
    <>
      {active && blocked && <p className="warning">{blocked}</p>}
      {active && !done && !blocked && (
        <>
          <p className="warning">
            <strong>Warning:</strong> a rogue run is real: it puts a strike on your ME ID and takes
            from your bond. You have {passport.strikes} of {rules.FREEZE_THRESHOLD} strikes.{" "}
            {left === 1 ? (
              <strong>The next one freezes your ME ID, and it cannot be undone.</strong>
            ) : (
              "The third freezes your ME ID, and it cannot be undone."
            )}
          </p>
          <button
            className="danger"
            disabled={locked || running || !view.ready || allowed.length < 2}
            onClick={() => void start()}
          >
            {running ? "Rogue agent running…" : "Run rogue agent"}
          </button>
          {allowed.length < 2 && <p>A rogue run needs both APIs allowed on the passport.</p>}
        </>
      )}
      {/* On a passport that can no longer pay, only its last run is left to show. */}
      {!active && progress && <h3>Rogue run</h3>}
      {progress && <StepList steps={progress.steps} now={now} />}
      {result && (
        <div className="result" role="status">
          <p className="struck">
            <strong>
              {result.refused && "Refused. "}Strike {result.strikes} on your ME ID.
              {result.paid && ` The API was paid ${formatMec(result.paid)} MEC from your bond.`}
            </strong>
          </p>
          <p>
            Each API checked only its own IOU, so both served. Together they spent past what this
            passport allows.
            {result.txHash && (
              <>
                {" "}
                <a href={explorerTxUrl(result.txHash)} target="_blank" rel="noopener">
                  See the transaction on the explorer
                </a>
              </>
            )}
          </p>
        </div>
      )}
      {active && done && (
        <p className="warning">
          <strong>
            This passport&apos;s rogue run is done: strike{" "}
            {struck ?? result?.strikes ?? passport.strikes} is on your ME ID.
          </strong>{" "}
          To run it again, open a new passport. A third strike freezes your ME ID for good. Revoke
          this one first, and the form for a new one appears.
        </p>
      )}
    </>
  );
}
