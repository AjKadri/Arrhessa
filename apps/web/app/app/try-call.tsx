"use client";

import { useRef, useState, type FormEvent } from "react";
import type { Passport } from "@arrhessa/core";
import { agentPassport, arrhessaFetch } from "@arrhessa/sdk";
import { API_URL } from "../../lib/config.ts";
import { store } from "../../lib/agent-store.ts";
import { contractClient, contractIds } from "../../lib/contract.ts";
import { load } from "../../lib/db.ts";

export interface Api {
  name: string;
  path: string;
  payee: string;
  price: string;
}

/** One paid call by the passport's agent, signed with the key kept in this browser. */
export function TryCall({ passport, apis }: { passport: Passport; apis: Api[] }) {
  const [answer, setAnswer] = useState("");
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const allowed = apis.filter((api) => passport.allowed.some((a) => a.payee === api.payee));
  if (allowed.length === 0) return null;

  async function call(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setAnswer("Calling…");
    const form = new FormData(event.currentTarget);
    try {
      const api = allowed.find((a) => a.path === form.get("api"))!;
      const agentKey = await load<Uint8Array>(`agent-key ${passport.agent_pubkey}`);
      if (!agentKey) throw new Error("This passport's agent key is not in this browser.");
      const response = await arrhessaFetch(
        `${API_URL}${api.path}`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ text: form.get("text"), to: "French" }),
        },
        {
          passport: await agentPassport(
            contractClient(),
            passport.passport_id,
            await contractIds(),
          ),
          agentKey,
          store,
        },
      );
      const body = (await response.json()) as {
        result?: string;
        error?: string;
        reason?: string;
      };
      setAnswer(
        response.ok ? body.result! : `Not served: ${body.error ?? body.reason ?? response.status}`,
      );
    } catch (error) {
      setAnswer(`Not served: ${(error as Error).message}`);
    }
    inFlight.current = false;
    setBusy(false);
  }

  return (
    <form onSubmit={call}>
      <h3>Make a paid call</h3>
      <label>
        API
        <select name="api">
          {allowed.map((api) => (
            <option key={api.path} value={api.path}>
              {api.name === "Translate" ? "Translate into French" : api.name}
            </option>
          ))}
        </select>
      </label>
      <label>
        Text
        <input
          name="text"
          defaultValue="An agent passport limits what an AI agent can spend."
          maxLength={4000}
          required
        />
      </label>
      <button disabled={busy}>Call</button>
      {answer && <p role="status">{answer}</p>}
    </form>
  );
}
