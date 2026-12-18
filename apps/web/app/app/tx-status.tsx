"use client";

import { useEffect, useState } from "react";
import { explorerTxUrl } from "@arrhessa/chain";

export type TxState =
  | { phase: "pending"; label: string; since: number }
  | { phase: "confirmed"; label: string; txHash?: string | undefined }
  | { phase: "failed"; label: string; reason: string; retry: () => void }
  | { phase: "unsure"; label: string; reason: string }
  | { phase: "invalid"; reason: string };

/** Seconds since `since`, counting up. */
export function useElapsed(since: number): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  return Math.max(0, Math.floor((now - since) / 1000));
}

/** What went wrong, in words a person can act on. */
export function plainReason(raw: string): string {
  if (/insufficient funds/i.test(raw)) {
    return "Your wallet does not have enough MEC for this. Lower the amounts, or get more from the faucet.";
  }
  if (/did|me id/i.test(raw) && /not found|no active/i.test(raw)) {
    return "This address has no active ME ID yet.";
  }
  if (/withdraw opens|grace period/i.test(raw)) {
    return "Withdraw opens 10 minutes after revoking. Try again when the countdown ends.";
  }
  if (/frozen/i.test(raw)) return "This ME ID is frozen after three strikes.";
  if (!raw) return "The chain did not accept it.";
  return `The chain said: ${raw.replace(/\s+/g, " ").slice(0, 160)}${raw.length > 160 ? "…" : ""}`;
}

export const clock = (seconds: number) =>
  `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;

function Pending({ label, since }: { label: string; since: number }) {
  const seconds = useElapsed(since);
  return (
    <p role="status">
      <span className="spinner" aria-hidden /> {label}: sent, waiting for the chain to confirm (
      {clock(seconds)}). This usually takes under 30 seconds.
    </p>
  );
}

/** Where a transaction is: pending, confirmed with its link, or failed with a retry. */
export function TxStatus({ state }: { state: TxState }) {
  switch (state.phase) {
    case "pending":
      return <Pending label={state.label} since={state.since} />;
    case "confirmed":
      return (
        <p role="status">
          ✅ {state.label}: confirmed on chain
          {state.txHash && (
            <>
              {" · "}
              <a href={explorerTxUrl(state.txHash)} target="_blank" rel="noopener">
                Explorer
              </a>
            </>
          )}
        </p>
      );
    case "failed":
      return (
        <p role="alert" className="error">
          {state.label} did not go through. {plainReason(state.reason)}{" "}
          <button className="quiet" onClick={state.retry}>
            Retry
          </button>
        </p>
      );
    case "invalid":
      return (
        <p role="alert" className="error">
          {state.reason}
        </p>
      );
    case "unsure":
      return (
        <p role="status">
          {state.label}: could not confirm. It may still go through, so check the feed and your
          passport before trying again. {state.reason}
        </p>
      );
  }
}
