"use client";

import { useRef, useState } from "react";
import { formatMec, type Passport } from "@arrhessa/core";
import { rules } from "@arrhessa/mock";
import { agentPassport, arrhessaFetch, RogueImpossible, rogueRun } from "@arrhessa/sdk";
import { API_URL } from "../../lib/config.ts";
import { store } from "../../lib/agent-store.ts";
import { contractClient, contractIds } from "../../lib/contract.ts";
import { load } from "../../lib/db.ts";
import type { Api } from "./try-call.tsx";

const SENTENCES = [
  "An agent passport limits what an AI agent can spend.",
  "Every call is paid with a signed IOU that settles on chain.",
  "A strike on the owner's ME ID makes overspending costly.",
];

/** Your agent, running in this browser with the key only this browser holds. */
export function Playground({ passport, apis }: { passport: Passport; apis: Api[] }) {
  const [lines, setLines] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const allowed = apis.filter((api) => passport.allowed.some((a) => a.payee === api.payee));
  const say = (line: string) => setLines((all) => [...all, line]);
  const name = (payee: string) => apis.find((a) => a.payee === payee)?.name ?? payee;

  async function run(work: (key: Uint8Array) => Promise<void>) {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setLines([]);
    try {
      const key = await load<Uint8Array>(`agent-key ${passport.agent_pubkey}`);
      if (!key) throw new Error("This passport's agent key is not in this browser.");
      await work(key);
    } catch (error) {
      say(
        error instanceof RogueImpossible
          ? `The rogue run did not start: ${error.message}.`
          : `Stopped: ${(error as Error).message}`,
      );
    }
    inFlight.current = false;
    setBusy(false);
  }

  /** The agent signs what it owes each API so far, read from this browser's record. */
  const owed = async () => {
    const key = JSON.stringify([...Object.values(await contractIds()), passport.passport_id]);
    const state = await store.update(key, (current) => current);
    return Object.entries(state)
      .map(([payee, s]) => `${name(payee)} ${formatMec(s.cumulative)} MEC (IOU ${s.seq})`)
      .join(", ");
  };

  async function paidCalls(key: Uint8Array) {
    const chain = await contractIds();
    for (let i = 0; i < 4; i++) {
      const api = allowed[i % allowed.length]!;
      say(`Call ${i + 1}: ${api.name}…`);
      const response = await arrhessaFetch(
        `${API_URL}${api.path}`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ text: SENTENCES[i % SENTENCES.length], to: "French" }),
        },
        {
          passport: await agentPassport(contractClient(), passport.passport_id, chain),
          agentKey: key,
          store,
        },
      ).catch((error: Error) => error);
      if (response instanceof Error) {
        say(`Not sent: ${response.message}`);
        return;
      }
      say(
        response.ok
          ? `Served. The agent now owes: ${await owed()}.`
          : `Not served: ${response.status}`,
      );
    }
    say("Done. The APIs settle these IOUs on chain within about a minute; watch the live feed.");
  }

  async function rogue(key: Uint8Array) {
    if (allowed.length < 2) throw new Error("allow both APIs on the passport first");
    const chain = await contractIds();
    say("The agent signs an IOU for each API that its limits cannot cover together…");
    const result = await rogueRun({
      client: contractClient(),
      passportId: passport.passport_id,
      chain,
      agentKey: key,
      store,
      price: BigInt(allowed[0]!.price),
      calls: [allowed[0]!, allowed[1]!].map((api) => ({
        url: `${API_URL}${api.path}`,
        payee: api.payee,
        body: { text: SENTENCES[0], to: "French" },
      })) as [never, never],
    });
    const served = (status: number) => status >= 200 && status < 300;
    for (const r of result.responses)
      say(
        served(r.status)
          ? `${name(r.payee)}: served. It checked only its own IOU.`
          : `${name(r.payee)}: not served (${r.status}), so nothing is owed for it.`,
      );
    if (!result.responses.every((r) => served(r.status))) {
      say("Both APIs have to serve for the agent to overspend. Nothing was struck; try again.");
      return;
    }
    say(
      `Each API was promised another ${formatMec(result.units * BigInt(allowed[0]!.price))} MEC and checked only its own IOU, so both served the call. ` +
        "Together they spend past what this passport allows. When they settle, the contract refuses the second payment, a strike goes on your ME ID, and the API is paid from your bond. Watch the live feed, or open the public page.",
    );
  }

  if (allowed.length === 0) return null;
  const left = rules.FREEZE_THRESHOLD - passport.strikes;
  return (
    <div>
      <h3>Agent playground</h3>
      <p>
        Run your agent from this browser. It signs each payment with its own key; nothing leaves
        this page except the IOUs.
      </p>
      <button disabled={busy} onClick={() => run(paidCalls)}>
        Run agent: 4 paid calls
      </button>
      <p className="warning">
        <strong>Warning:</strong> a rogue run is real: it puts a strike on your ME ID and takes from
        your bond. You have {passport.strikes} of {rules.FREEZE_THRESHOLD} strikes.{" "}
        {left === 1 ? (
          <strong>The next one freezes your ME ID, and it cannot be undone.</strong>
        ) : (
          "The third freezes your ME ID, and it cannot be undone."
        )}
      </p>
      <button className="danger" disabled={busy || allowed.length < 2} onClick={() => run(rogue)}>
        Run rogue agent
      </button>
      {lines.length > 0 && (
        <ul role="status" className="playground">
          {lines.map((line, i) => (
            <li key={i}>{line}</li>
          ))}
        </ul>
      )}
    </div>
  );
}
