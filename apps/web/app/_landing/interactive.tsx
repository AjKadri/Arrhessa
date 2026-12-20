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
          <strong>{rules.FREEZE_THRESHOLD}rd strike freezes your whole ME ID</strong>: every
          passport on it, and the bond stops paying.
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

function useStats(): Stats | undefined {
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
  return stats;
}

// The headline run of docs/run-records.md, and an ordinary settlement.
const PROOF: [keyof Stats, string, string][] = [
  ["passports", "passports", "/verify/5"],
  [
    "settled",
    "IOUs settled",
    explorerTxUrl("086BA63B19473FB7F30E887DA8E94D76174F7F645968D1A594D39ED8141304C1"),
  ],
  [
    "strikes",
    "strikes",
    explorerTxUrl("C0FC9FDAA3DEA741944328E8E7B30FDFB9921E4D3A97738CA9DABF69571C66FB"),
  ],
];

/** Live totals under the headline, each a link to one example of the thing counted. */
export function HeroNumbers() {
  const stats = useStats();
  return (
    <ul className="lp-numbers" aria-label="Live totals from the indexer">
      {PROOF.map(([key, label, href]) => (
        <li key={key}>
          <a href={href} {...(href.startsWith("http") && { target: "_blank", rel: "noopener" })}>
            <strong className="mono">{stats ? stats[key] : "…"}</strong> {label}
          </a>
        </li>
      ))}
    </ul>
  );
}

export function LiveTotals() {
  const stats = useStats();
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
