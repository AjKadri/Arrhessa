"use client";

import type { FormEvent } from "react";
import { formatMec, parseMec, type ExecuteMsg, type Passport } from "@arrhessa/core";
import { SIMULATED } from "../../lib/config.ts";
import { FeedList } from "../../lib/feed.tsx";
import { exitButtons, usedPercent } from "../../lib/passport-state.ts";
import { StateNote, usePassportView } from "../../lib/state-note.tsx";
import { Playground } from "./playground.tsx";
import { TryCall, type Api } from "./try-call.tsx";
import { TxStatus, type TxState } from "./tx-status.tsx";

/** Sends once, then reads the contract to say whether it landed. */
export type Send = (
  at: string,
  label: string,
  msg: ExecuteMsg,
  funds: bigint,
  landed: (all: Passport[]) => boolean,
) => Promise<void>;

export function PassportCard({
  passport: p,
  mine,
  apis,
  busy,
  status,
  send,
  invalid,
}: {
  passport: Passport;
  mine: boolean;
  apis: Api[] | undefined;
  busy: boolean;
  status: TxState | undefined;
  send: Send;
  invalid: (reason: string) => void;
}) {
  const view = usePassportView(p);
  const id = p.passport_id;
  const find = (all: Passport[]) => all.find((x) => x.passport_id === id)!;
  const open = view.screen !== "withdrawn";
  const exit = exitButtons(view, view.wait, view);
  const percent = usedPercent(p.spent_today, p.daily_cap);

  function addFunds(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const target = form.get("target") === "bond" ? "bond" : "budget";
    const field = target === "bond" ? "bond" : "budget_remaining";
    try {
      const amount = parseMec(String(form.get("amount")));
      if (amount === 0n) throw new Error("Add more than zero.");
      const before = BigInt(p[field]);
      void send(
        id,
        "Add funds",
        { deposit: { passport_id: id, target } },
        amount,
        (all) => BigInt(find(all)[field]) > before,
      );
    } catch (error) {
      invalid((error as Error).message);
    }
  }

  return (
    <section>
      <h2>
        Passport {id}: <span className={`status-${view.screen}`}>{view.screen}</span>
      </h2>
      {SIMULATED && (
        <p>
          <strong>Simulated contract</strong>
        </p>
      )}
      <StateNote view={view} owner={mine} />
      {open && (
        <>
          <div className="spend">
            <p>
              Spent today (UTC): <strong>{formatMec(p.spent_today)}</strong> of{" "}
              {formatMec(p.daily_cap)} MEC
            </p>
            <div
              className="bar"
              role="meter"
              aria-label="Daily cap used"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={percent}
            >
              <i style={{ width: `${percent}%` }} />
            </div>
            <p className="total">
              <strong>{formatMec(p.budget_remaining)} MEC</strong> of budget left
            </p>
          </div>
          <p>
            Bond {formatMec(p.bond)} MEC · Per call {formatMec(p.per_call_cap)} MEC ·{" "}
            <span className={p.strikes ? "struck" : undefined}>Strikes {p.strikes}</span>
          </p>
        </>
      )}
      <p>
        Agent key <code>{p.agent_pubkey}</code>
      </p>
      {!mine ? (
        <p>
          Owned by another wallet on your ME ID: <code>{p.owner}</code>
        </p>
      ) : (
        open && (
          <>
            {exit.revoke && (
              <>
                <button
                  className="quiet"
                  disabled={busy}
                  onClick={() =>
                    send(
                      id,
                      "Revoke",
                      { revoke: { passport_id: id } },
                      0n,
                      (all) => find(all).status === "revoked",
                    )
                  }
                >
                  Revoke
                </button>
                <p>
                  Revoking stops the agent. You can withdraw 10 minutes later, so APIs can collect
                  what they earned.
                </p>
              </>
            )}
            {exit.withdraw !== "hidden" && (
              <button
                disabled={busy || exit.withdraw === "disabled"}
                onClick={() =>
                  send(id, "Withdraw", { withdraw: { passport_id: id } }, 0n, (all) => {
                    const now = find(all);
                    return now.budget_remaining === "0" && now.bond === "0";
                  })
                }
              >
                Withdraw
              </button>
            )}
          </>
        )
      )}
      {status && <TxStatus state={status} />}
      {mine && view.screen === "active" && (
        <>
          <form onSubmit={addFunds}>
            <h3>Add funds</h3>
            <label>
              Add to
              <select name="target">
                <option value="budget">Budget (what the agent may spend)</option>
                <option value="bond">Bond (what backs its promises)</option>
              </select>
            </label>
            <label>
              Amount (MEC)
              <input name="amount" defaultValue="0.02" inputMode="decimal" required />
            </label>
            <button className="quiet" disabled={busy}>
              Add funds
            </button>
          </form>
          {apis && <TryCall passport={p} apis={apis} />}
        </>
      )}
      {/* Stays up after a freeze, so a run that caused it can still be read. */}
      {mine && open && apis && <Playground passport={p} apis={apis} view={view} />}
      <h3>Live feed</h3>
      <FeedList passport={id} limit={20} />
      <p>
        <a href={`/verify/${id}`}>Public page for this passport</a>
      </p>
    </section>
  );
}
