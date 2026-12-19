"use client";

import { useEffect, useState } from "react";
import type { Step } from "../../lib/agent-run.ts";
import { clock } from "./tx-status.tsx";

/** The time, once a second while something is being waited for. */
export function useNow(ticking: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!ticking) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [ticking]);
  return now;
}

const marks = { pending: "○", running: "", done: "✓", failed: "✗" };

export function StepList({ steps, now }: { steps: Step[]; now: number }) {
  return (
    <ol className="steps" aria-live="polite">
      {steps.map((step) => (
        <li key={step.label} className={step.state}>
          <span className="mark" aria-label={step.state}>
            {step.state === "running" ? <span className="spinner" /> : marks[step.state]}
          </span>
          <span>
            {step.label}
            {step.note && <small>{step.note}</small>}
          </span>
          {step.from !== undefined && (
            <time>{clock(Math.max(0, Math.floor(((step.to ?? now) - step.from) / 1000)))}</time>
          )}
        </li>
      ))}
    </ol>
  );
}
