"use client";

import { useCallback, useRef, useState } from "react";
import { formatMec, type Passport } from "@arrhessa/core";
import { agentPassport, arrhessaFetch } from "@arrhessa/sdk";
import { API_URL } from "../../lib/config.ts";
import { store } from "../../lib/agent-store.ts";
import { contractClient, contractIds } from "../../lib/contract.ts";
import { load } from "../../lib/db.ts";
import type { Step } from "../../lib/agent-run.ts";
import type { LiveView } from "../../lib/state-note.tsx";
import { RogueAgent } from "./rogue-agent.tsx";
import { StepList, useNow } from "./step-list.tsx";
import type { Api } from "./try-call.tsx";

const SENTENCES = [
  "An agent passport limits what an AI agent can spend.",
  "Every call is paid with a signed IOU that settles on chain.",
  "A strike on the owner's ME ID makes overspending costly.",
];

/** Your agent, running in this browser with the key only this browser holds. */
export function Playground({
  passport,
  apis,
  view,
}: {
  passport: Passport;
  apis: Api[];
  view: LiveView;
}) {
  const [steps, setSteps] = useState<Step[]>([]);
  const [busy, setBusy] = useState(false);
  const [rogue, setRogue] = useState(false);
  const onRogue = useCallback((running: boolean) => setRogue(running), []);
  const inFlight = useRef(false);
  const now = useNow(busy);
  const allowed = apis.filter((api) => passport.allowed.some((a) => a.payee === api.payee));
  const name = (payee: string) => apis.find((a) => a.payee === payee)?.name ?? payee;
  const active = view.screen === "active";

  /** The agent signs what it owes each API so far, read from this browser's record. */
  const owed = async () => {
    const key = JSON.stringify([...Object.values(await contractIds()), passport.passport_id]);
    const state = await store.update(key, (current) => current);
    return Object.entries(state)
      .map(([payee, s]) => `${name(payee)} ${formatMec(s.cumulative)} MEC (IOU ${s.seq})`)
      .join(", ");
  };

  async function paidCalls() {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    const all: Step[] = [0, 1, 2, 3].map((i) => ({
      label: `Call ${i + 1}: ${allowed[i % allowed.length]!.name}`,
      state: "pending",
    }));
    let at = 0;
    const set = (change: Partial<Step>) => {
      all[at] = { ...all[at]!, ...change };
      setSteps([...all]);
    };
    try {
      const key = await load<Uint8Array>(`agent-key ${passport.agent_pubkey}`);
      if (!key) throw new Error("This passport's agent key is not in this browser.");
      const chain = await contractIds();
      for (; at < all.length; at++) {
        const api = allowed[at % allowed.length]!;
        set({ state: "running", from: Date.now() });
        const response = await arrhessaFetch(
          `${API_URL}${api.path}`,
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ text: SENTENCES[at % SENTENCES.length], to: "French" }),
          },
          {
            passport: await agentPassport(contractClient(), passport.passport_id, chain),
            agentKey: key,
            store,
          },
        );
        if (!response.ok) {
          set({
            state: "failed",
            to: Date.now(),
            note: `Not served (${response.status}), so this call is not charged.`,
          });
          continue;
        }
        set({
          state: "done",
          to: Date.now(),
          note: `Served. The agent now owes: ${await owed()}.`,
        });
      }
    } catch (error) {
      // What was running failed; the calls after it were never made.
      at = Math.min(at, all.length - 1);
      set({ state: "failed", to: Date.now(), note: `Not sent: ${(error as Error).message}` });
    }
    inFlight.current = false;
    setBusy(false);
  }

  if (allowed.length === 0) return null;
  const served = !busy && steps.some((s) => s.state === "done");
  return (
    <div>
      {active && <h3>Agent playground</h3>}
      {active && (
        <>
          <p>
            Run your agent from this browser. It signs each payment with its own key; nothing leaves
            this page except the IOUs.
          </p>
          <button disabled={busy || rogue} onClick={() => void paidCalls()}>
            {busy ? "Agent running…" : "Run agent: 4 paid calls"}
          </button>
        </>
      )}
      {steps.length > 0 && <StepList steps={steps} now={now} />}
      {served && (
        <p>Done. The APIs settle these IOUs on chain within about a minute; watch the live feed.</p>
      )}
      <RogueAgent
        passport={passport}
        allowed={allowed}
        view={view}
        locked={busy}
        onRunning={onRogue}
      />
    </div>
  );
}
