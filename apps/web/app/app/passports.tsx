"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { formatMec, parseMec, publicKeyOf, type ExecuteMsg, type Passport } from "@arrhessa/core";
import { API_URL, SIMULATED } from "../../lib/config.ts";
import { contractClient } from "../../lib/contract.ts";
import { save } from "../../lib/db.ts";
import { FeedList } from "../../lib/feed.tsx";
import type { Wallet } from "../../lib/wallet.ts";
import { Playground } from "./playground.tsx";
import { TryCall, type Api } from "./try-call.tsx";
import { TxStatus, type TxState } from "./tx-status.tsx";

const toBase64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));

export function Passports({ wallet, did }: { wallet: Wallet; did: string }) {
  const client = useMemo(() => contractClient(wallet.privateKey), [wallet]);
  const [passports, setPassports] = useState<Passport[]>();
  const [apis, setApis] = useState<Api[]>();
  const [status, setStatus] = useState<TxState>();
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
        () => setProblem("Chain unreachable. Trying again."),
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

  /** Sends once, then reads the contract to say whether it landed. */
  async function send(
    label: string,
    msg: ExecuteMsg,
    funds: bigint,
    landed: (all: Passport[]) => boolean,
  ) {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setStatus({ phase: "pending", label, since: Date.now() });
    let failure = "";
    let txHash: string | undefined;
    try {
      txHash = (await client.execute(msg, funds)).txHash;
    } catch (error) {
      failure = (error as Error).message;
    }
    try {
      const done = landed(await refresh());
      setStatus(
        done
          ? { phase: "confirmed", label, txHash }
          : {
              phase: "failed",
              label,
              reason: failure,
              retry: () => void send(label, msg, funds, landed),
            },
      );
    } catch {
      setStatus({ phase: "unsure", label, reason: failure });
    }
    inFlight.current = false;
    setBusy(false);
  }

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
      setStatus({ phase: "invalid", reason: (error as Error).message });
    }
  }

  const find = (all: Passport[], id: string) => all.find((p) => p.passport_id === id)!;

  if (!passports) return <p>{problem || "Loading passports…"}</p>;
  const frozen = passports.some((p) => p.status === "frozen");
  const usable = passports.some((p) => p.owner === wallet.address && p.status === "active");

  return (
    <>
      {problem && <p className="error">{problem}</p>}
      {status && <TxStatus state={status} />}
      {passports.map((p) => (
        <section key={p.passport_id}>
          <h2>
            Passport {p.passport_id}: <span className={`status-${p.status}`}>{p.status}</span>
          </h2>
          {SIMULATED && (
            <p>
              <strong>Simulated contract</strong>
            </p>
          )}
          <p>
            Budget {formatMec(p.budget_remaining)} MEC · Bond {formatMec(p.bond)} MEC ·{" "}
            <span className={p.strikes ? "struck" : undefined}>Strikes {p.strikes}</span>
          </p>
          <p>
            Per call {formatMec(p.per_call_cap)} · Per day {formatMec(p.daily_cap)} · Spent today{" "}
            {formatMec(p.spent_today)}
          </p>
          <p>
            Agent key <code>{p.agent_pubkey}</code>
          </p>
          {p.owner !== wallet.address ? (
            <p>
              Owned by another wallet on your ME ID: <code>{p.owner}</code>
            </p>
          ) : (
            <>
              <button
                className="quiet"
                disabled={busy || p.status === "revoked"}
                onClick={() =>
                  send(
                    "Revoke",
                    { revoke: { passport_id: p.passport_id } },
                    0n,
                    (all) => find(all, p.passport_id).status !== "active",
                  )
                }
              >
                Revoke
              </button>
              <button
                className="quiet"
                disabled={
                  busy || p.status === "active" || (p.budget_remaining === "0" && p.bond === "0")
                }
                onClick={() =>
                  send("Withdraw", { withdraw: { passport_id: p.passport_id } }, 0n, (all) => {
                    const now = find(all, p.passport_id);
                    return now.budget_remaining === "0" && now.bond === "0";
                  })
                }
              >
                Withdraw
              </button>
              <p>Withdraw works 10 minutes after revoking, so APIs can collect what they earned.</p>
              {p.status === "active" && apis && <TryCall passport={p} apis={apis} />}
              {p.status === "active" && apis && <Playground passport={p} apis={apis} />}
            </>
          )}
          <h3>Live feed</h3>
          <FeedList passport={p.passport_id} limit={20} />
          <p>
            <a href={`/verify/${p.passport_id}`}>Public page for this passport</a>
          </p>
        </section>
      ))}
      {frozen && (
        <section>
          <h2>Your ME ID is frozen</h2>
          <p>
            It has three strikes, so it cannot open another passport. You can revoke this one and
            withdraw what is left 10 minutes later.
          </p>
        </section>
      )}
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
                ["budget", "Budget (MEC)", "0.05"],
                ["bond", "Bond (MEC)", "0.04"],
                ["per_call_cap", "Most per call (MEC)", "0.01"],
                ["daily_cap", "Most per day (MEC)", "0.05"],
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
                      defaultValue="0.04"
                      inputMode="decimal"
                      required
                    />
                  </label>
                </fieldset>
              ))}
              <button disabled={busy}>Create passport</button>
            </form>
          )}
        </section>
      )}
    </>
  );
}
