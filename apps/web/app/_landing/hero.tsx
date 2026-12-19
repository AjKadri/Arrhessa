"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { ChainUnreachable, formatMec, type Passport } from "@arrhessa/core";
import { DEMO_AGENT_DID, SIMULATED } from "../../lib/config.ts";
import { contractClient } from "../../lib/contract.ts";
import { ChainNotice } from "../../lib/chain-notice.tsx";
import { useFeed } from "../../lib/feed.tsx";
import { heroFocus } from "../../lib/hero.ts";

/** Counts toward a new value instead of jumping. */
function useCountUp(target: number): number {
  const [shown, setShown] = useState(target);
  const from = useRef(target);
  useEffect(() => {
    const start = from.current;
    if (start === target) return;
    const begin = performance.now();
    let frame = 0;
    const step = (now: number) => {
      const t = Math.min(1, (now - begin) / 700);
      const value = start + (target - start) * (1 - Math.pow(1 - t, 3));
      from.current = value;
      setShown(value);
      if (t < 1) frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [target]);
  return shown;
}

const short = (did: string) => (did.length > 10 ? `${did.slice(0, 4)}…${did.slice(-4)}` : did);

/** The live passport: the demo agent's if there is one, else the busiest recent passport. */
export function LivePassport() {
  const { feed, down } = useFeed(undefined, 100);
  const client = useMemo(() => contractClient(), []);
  const [passport, setPassport] = useState<Passport>();
  // The contract has no such passport, as opposed to not having answered.
  const [missing, setMissing] = useState(false);

  const focus = heroFocus(feed?.events, DEMO_AGENT_DID, down);

  useEffect(() => {
    if (!focus) return;
    let stopped = false;
    const read = () =>
      client.passport(focus).then(
        (p) => !stopped && setPassport(p),
        (error) => !stopped && !(error instanceof ChainUnreachable) && setMissing(true),
      );
    void read();
    const timer = setInterval(read, 6000);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [client, focus]);

  const calls = (feed?.events ?? []).filter((e) => e.type === "call" && e.passportId === focus);
  const owed = calls.reduce((sum, e) => sum + Number(e.attributes["amount"] ?? 0), 0);
  const counter = useCountUp(owed);
  const label =
    DEMO_AGENT_DID && passport?.owner_did === DEMO_AGENT_DID
      ? "Arrhessa demo agent"
      : "Live passport";

  return (
    <div className="lp-card" aria-live="polite">
      <ChainNotice />
      <div className="lp-card-top">
        <span className="lp-chip">{SIMULATED ? "Simulated contract" : label}</span>
        <span className={`lp-status lp-status-${passport?.status ?? "none"}`}>
          {passport?.status ?? (missing ? "none" : "loading")}
        </span>
      </div>
      {passport ? (
        <>
          <p className="lp-card-title">Passport {passport.passport_id}</p>
          <dl className="lp-dl">
            <div>
              <dt>Owner ME ID</dt>
              <dd className="mono">{short(passport.owner_did)}</dd>
            </div>
            <div>
              <dt>Budget left</dt>
              <dd className="mono">{formatMec(passport.budget_remaining)} MEC</dd>
            </div>
            <div>
              <dt>Bond</dt>
              <dd className="mono">{formatMec(passport.bond)} MEC</dd>
            </div>
            <div>
              <dt>Strikes</dt>
              <dd className={`mono ${passport.strikes > 0 ? "lp-red" : ""}`}>{passport.strikes}</dd>
            </div>
          </dl>
          <div className="lp-iou">
            <span>Signed by the agent in recent activity</span>
            <strong className="mono">{formatMec(BigInt(Math.round(counter)))} MEC</strong>
            <small>{calls.length} paid calls among the latest 100 events</small>
          </div>
        </>
      ) : (
        <p className="lp-muted">
          {missing ? (
            "No passport to show yet."
          ) : (
            <>
              <span className="spinner" aria-hidden />{" "}
              {focus ? `Loading passport ${focus}…` : "Loading the latest passport…"}
            </>
          )}
        </p>
      )}
    </div>
  );
}
