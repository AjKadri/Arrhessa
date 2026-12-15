"use client";

import { useEffect, useState } from "react";
import { formatMec } from "@arrhessa/core";
import { explorerTxUrl } from "@arrhessa/chain";
import { rules } from "@arrhessa/mock";
import { INDEXER_URL } from "../../lib/config.ts";

const mec = (n: number) => BigInt(Math.round(n * 1e8));

/** What an API is protected for, from the same rules the contract follows. */
export function TryIt() {
  const [budget, setBudget] = useState(0.5);
  const [bond, setBond] = useState(0.2);
  const [allowance, setAllowance] = useState(0.1);
  // The worst case for one API: the agent runs it up as far as its allowance goes.
  const covered = rules.slashAmount(mec(allowance), mec(bond), mec(allowance));
  const sliders: [string, number, (n: number) => void, number][] = [
    ["Budget", budget, setBudget, 1],
    ["Bond", bond, setBond, 1],
    ["One API's allowance", allowance, setAllowance, 0.5],
  ];
  return (
    <div className="lp-try">
      <div>
        {sliders.map(([name, value, set, max]) => (
          <label key={name} className="lp-slider">
            <span>
              {name} <strong className="mono">{value.toFixed(2)} MEC</strong>
            </span>
            <input
              type="range"
              min={0.01}
              max={max}
              step={0.01}
              value={value}
              onChange={(e) => set(Number(e.target.value))}
            />
          </label>
        ))}
      </div>
      <div className="lp-result">
        <p>
          If the agent runs up credit with one API and the vault runs dry, that API is repaid up to{" "}
          <strong className="mono">{formatMec(covered)} MEC</strong> from your bond.
        </p>
        <p>
          That is one strike on your ME ID. The{" "}
          <strong>{rules.FREEZE_THRESHOLD}rd strike freezes</strong> the passport, and the bond
          stops paying.
        </p>
        <p className="lp-muted">
          Your budget of {budget.toFixed(2)} MEC is the most the agent can ever spend without a
          strike.
        </p>
      </div>
    </div>
  );
}

interface Stats {
  passports: number;
  calls: number;
  settled: number;
  strikes: number;
  slashed: number;
}

export function LiveTotals() {
  const [stats, setStats] = useState<Stats>();
  useEffect(() => {
    let stopped = false;
    const read = () =>
      fetch(`${INDEXER_URL}/stats`)
        .then((r) => r.json() as Promise<Stats>)
        .then((s) => !stopped && setStats(s))
        .catch(() => {});
    void read();
    const timer = setInterval(read, 10_000);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, []);
  const items: [keyof Stats, string][] = [
    ["passports", "Passports created"],
    ["calls", "Paid calls"],
    ["settled", "Settlements on chain"],
    ["strikes", "Strikes recorded"],
  ];
  return (
    <ul className="lp-totals">
      {items.map(([key, label]) => (
        <li key={key}>
          <strong className="mono">{stats ? stats[key] : "–"}</strong>
          <span>{label}</span>
        </li>
      ))}
    </ul>
  );
}

export const Explorer = ({ hash, children }: { hash: string; children: string }) => (
  <a href={explorerTxUrl(hash)} target="_blank" rel="noopener">
    {children}
  </a>
);
