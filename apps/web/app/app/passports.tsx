"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { formatMec, parseMec, publicKeyOf, type Passport } from "@arrhessa/core";
import { API_URL, SIMULATED } from "../../lib/config.ts";
import { contractClient } from "../../lib/contract.ts";
import { save } from "../../lib/db.ts";
import { DEFAULTS } from "../../lib/defaults.ts";
import { txOutcome } from "../../lib/passport-state.ts";
import type { Wallet } from "../../lib/wallet.ts";
import { PassportCard, type Send } from "./passport-card.tsx";
import type { Api } from "./try-call.tsx";
import { TxStatus, type TxState } from "./tx-status.tsx";

const toBase64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));

export function Passports({ wallet, did }: { wallet: Wallet; did: string }) {
  const client = useMemo(() => contractClient(wallet.privateKey), [wallet]);
  const [passports, setPassports] = useState<Passport[]>();
  const [apis, setApis] = useState<Api[]>();
  // Shown beside what was clicked: a passport's id, or "new" for the create form.
  const [status, setStatus] = useState<{ at: string; state: TxState }>();
  const [problem, setProblem] = useState("");
  const [busy, setBusy] = useState(false);
  // State updates too late to stop a double click; a ref does not.
  const inFlight = useRef(false);

  const refresh = useCallback(async () => {
    const found = await client.passportByDid(did);
    setPassports(found.passports);
    return found.passports;
  }, [client, did]);

  useEffect(() => {
    const check = () => {
      refresh().then(
        () => setProblem(""),
        // The notice at the top of the page says why.
        () => setProblem("Could not read your passports yet. Trying again."),
      );
      fetch(`${API_URL}/apis`)
        .then((r) => r.json())
        .then((body: { apis: Api[] }) => setApis(body.apis))
        .catch(() => setApis(undefined));
    };
    check();
    const timer = setInterval(check, 5000);
    return () => clearInterval(timer);
  }, [refresh]);

  const send: Send = async (at, label, msg, funds, landed) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    const show = (state: TxState) => setStatus({ at, state });
    show({ phase: "pending", label, since: Date.now() });
    let failure = "";
    let caught: unknown;
    let sent = false;
    let txHash: string | undefined;
    try {
      txHash = (await client.execute(msg, funds)).txHash;
      sent = true;
    } catch (error) {
      caught = error;
      failure = (error as Error).message;
    }
    try {
      const all = await refresh();
      const outcome = txOutcome(sent, !sent && landed(all), caught);
      const retry = () => void send(at, label, msg, funds, landed);
      show(
        outcome === "confirmed"
          ? { phase: outcome, label, txHash }
          : outcome === "failed"
            ? { phase: outcome, label, reason: failure, retry }
            : { phase: outcome, label, reason: failure },
      );
    } catch {
      show({ phase: "unsure", label, reason: failure });
    }
    inFlight.current = false;
    setBusy(false);
  };

  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (inFlight.current) return;
    const form = new FormData(event.currentTarget);
    const amount = (name: string) => parseMec(String(form.get(name)));
    try {
      const allowed = (apis ?? [])
        .filter((api) => form.get(`use-${api.payee}`))
        .map((api) => ({
          payee: api.payee,
          allowance: amount(`allowance-${api.payee}`).toString(),
        }));
      if (allowed.length === 0) throw new Error("Allow at least one API.");
      const budget = amount("budget");
      const bond = amount("bond");
      // Kept before it is registered, so a closed tab cannot lose it.
      const key = crypto.getRandomValues(new Uint8Array(32));
      const pubkey = toBase64(publicKeyOf(key));
      await save(`agent-key ${pubkey}`, key);
      await send(
        "new",
        "Create passport",
        {
          create_passport: {
            agent_pubkey: pubkey,
            budget: budget.toString(),
            bond: bond.toString(),
            per_call_cap: amount("per_call_cap").toString(),
            daily_cap: amount("daily_cap").toString(),
            allowed,
          },
        },
        budget + bond,
        (all) => all.some((p) => p.agent_pubkey === pubkey),
      );
    } catch (error) {
      setStatus({ at: "new", state: { phase: "invalid", reason: (error as Error).message } });
    }
  }

  if (!passports) return <p>{problem || "Loading passports…"}</p>;
  const at = (key: string) => (status?.at === key ? status.state : undefined);
  const frozen = passports.some((p) => p.status === "frozen");
  const usable = passports.some((p) => p.owner === wallet.address && p.status === "active");

  return (
    <>
      {problem && <p className="error">{problem}</p>}
      {/* A new passport takes the create form away, so its confirmation shows here. */}
      {at("new") && (usable || frozen) && <TxStatus state={at("new")!} />}
      {/* Newest first, so the one just made is not under the closed ones. */}
      {[...passports]
        .sort((a, b) => Number(b.passport_id) - Number(a.passport_id))
        .map((p) => (
          <PassportCard
            key={p.passport_id}
            passport={p}
            mine={p.owner === wallet.address}
            apis={apis}
            busy={busy}
            status={at(p.passport_id)}
            send={send}
            invalid={(reason) =>
              setStatus({ at: p.passport_id, state: { phase: "invalid", reason } })
            }
          />
        ))}
      {!usable && !frozen && (
        <section>
          <h2>Create a passport</h2>
          {SIMULATED && (
            <p>
              <strong>Simulated contract</strong> You are given 1 simulated MEC for this. Nothing
              leaves your wallet.
            </p>
          )}
          {!apis ? (
            <p className="error">The paid APIs are unreachable. Trying again.</p>
          ) : (
            <form onSubmit={create}>
              {[
                ["budget", "Budget (MEC)", DEFAULTS.budget],
                ["bond", "Bond (MEC)", DEFAULTS.bond],
                ["per_call_cap", "Most per call (MEC)", DEFAULTS.per_call_cap],
                ["daily_cap", "Most per day (MEC)", DEFAULTS.daily_cap],
              ].map(([name, text, value]) => (
                <label key={name}>
                  {text}
                  <input name={name} defaultValue={value} inputMode="decimal" required />
                </label>
              ))}
              {apis.map((api) => (
                <fieldset key={api.payee}>
                  <label>
                    <input type="checkbox" name={`use-${api.payee}`} defaultChecked /> {api.name} (
                    {formatMec(api.price)} MEC a call)
                  </label>
                  <label>
                    Allowance: most unpaid credit (MEC)
                    <input
                      name={`allowance-${api.payee}`}
                      defaultValue={DEFAULTS.allowance}
                      inputMode="decimal"
                      required
                    />
                  </label>
                </fieldset>
              ))}
              <button disabled={busy}>Create passport</button>
              {at("new") && <TxStatus state={at("new")!} />}
            </form>
          )}
        </section>
      )}
    </>
  );
}
