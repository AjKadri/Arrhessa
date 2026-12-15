"use client";

import { useEffect, useState } from "react";
import { formatMec } from "@arrhessa/core";
import { explorerTxUrl } from "@arrhessa/chain";
import { DEMO_AGENT_DID, INDEXER_URL } from "./config.ts";

interface Item {
  time: number;
  passportId: string;
  type: string;
  attributes: Record<string, string>;
  txHash?: string;
  source: string;
  simulated: boolean;
  ownerDid?: string;
}

interface Feed {
  events: Item[];
  unreachable: string[];
}

/** Recent activity, newest first. Undefined until the first answer. */
export function useFeed(passport?: string, limit = 20) {
  const [feed, setFeed] = useState<Feed>();
  const [down, setDown] = useState(false);
  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const query = new URLSearchParams({ limit: String(limit), ...(passport && { passport }) });
    async function check() {
      try {
        const response = await fetch(`${INDEXER_URL}/events?${query}`);
        const body = (await response.json()) as Feed;
        if (stopped) return;
        setFeed(body);
        setDown(false);
      } catch {
        if (!stopped) setDown(true);
      }
      if (!stopped) timer = setTimeout(check, 2000);
    }
    void check();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [passport, limit]);
  return { feed, down };
}

const reasons: Record<string, string> = {
  over_per_call_cap: "over the per-call cap",
  over_daily_cap: "over the daily cap",
  insufficient_budget: "not enough budget",
  payee_not_allowed: "API not allowed",
  equivocation: "two different IOUs with one number",
  revoked: "passport revoked",
  frozen: "passport frozen",
};

function describe({ type, attributes: a }: Item): string {
  const mec = (units = "0") => `${formatMec(units)} MEC`;
  const why = reasons[a.reason ?? ""] ?? a.reason;
  switch (type) {
    case "call":
      return `Paid call, ${mec(a.amount)} IOU`;
    case "created":
      return a.budget
        ? `Passport created: budget ${mec(a.budget)}, bond ${mec(a.bond)}`
        : "Passport created";
    case "revoked":
      return "Passport revoked by its owner";
    case "settled":
      return `Settled: ${mec(a.paid)} paid to an API`;
    case "refused":
      return `Settlement refused: ${why}`;
    case "strike":
      return `Strike ${a.strikes}: ${why}`;
    case "slashed":
      return `Slashed ${mec(a.amount)} from the bond`;
    case "frozen":
      return "Frozen after repeated strikes";
    case "withdrawn":
      return "Owner withdrew what was left";
    default:
      return type;
  }
}

export function FeedList({ passport, limit }: { passport?: string; limit?: number }) {
  const { feed, down } = useFeed(passport, limit);
  if (!feed) return <p>{down ? "The activity feed is unreachable. Trying again." : "Loading…"}</p>;
  return (
    <>
      {(down || feed.unreachable.length > 0) && (
        <p className="error">Part of the feed is unreachable, so this may be out of date.</p>
      )}
      {feed.events.length === 0 ? (
        <p>No activity yet.</p>
      ) : (
        <ul className="feed">
          {feed.events.map((item, i) => (
            <li key={`${item.source} ${item.time} ${i}`}>
              <span>{describe(item)}</span>
              <small>
                {DEMO_AGENT_DID && item.ownerDid === DEMO_AGENT_DID && (
                  <>
                    <strong>Arrhessa demo agent</strong> ·{" "}
                  </>
                )}
                <a href={`/verify/${item.passportId}`}>Passport {item.passportId}</a> ·{" "}
                <time>{new Date(item.time).toLocaleTimeString()}</time>
                {item.source === "api" && " · reported by the API, not settled yet"}
                {item.simulated && item.source === "contract" && " · simulated, no transaction"}
                {item.txHash && (
                  <>
                    {" · "}
                    <a href={explorerTxUrl(item.txHash)} target="_blank" rel="noopener">
                      Explorer
                    </a>
                  </>
                )}
              </small>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
