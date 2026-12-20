"use client";

import { useEffect, useState } from "react";
import { formatMec } from "@arrhessa/core";
import { explorerTxUrl } from "@arrhessa/chain";
import { DEMO_AGENT_DID, INDEXER_URL } from "./config.ts";
import { dateTime } from "./passport-state.ts";

export interface FeedItem {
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
  events: FeedItem[];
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

/** Why a settlement was refused, in plain words. */
const reasons: Record<string, string> = {
  over_per_call_cap: "the agent signed for more than its per-call limit",
  over_daily_cap: "the agent spent past its daily limit",
  insufficient_budget: "the agent spent more than the vault holds",
  payee_not_allowed: "the agent tried to pay an API that is not on its list",
  equivocation: "the agent signed two different amounts for one payment",
  revoked: "the passport had been revoked",
  frozen: "the passport was frozen",
};

/** Trouble reads red and money that arrived reads green. */
const tones: Record<string, string> = {
  refused: "bad",
  strike: "bad",
  slashed: "bad",
  frozen: "bad",
  settled: "ok",
};

function describe({ type, attributes: a }: FeedItem): string {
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
      return `Refused: ${why}`;
    case "strike":
      return `Strike ${a.strikes} on the owner's ME ID: ${why}`;
    case "slashed":
      return `The API was paid ${mec(a.amount)} from the bond`;
    case "frozen":
      return "The owner's whole ME ID is frozen after three strikes";
    case "withdrawn":
      return "Owner withdrew what was left";
    default:
      return type;
  }
}

export function FeedList({
  passport,
  limit = 20,
  owner,
}: {
  passport?: string;
  limit?: number;
  /** Only passports owned by this ME ID. */
  owner?: string;
}) {
  const { feed: all, down } = useFeed(passport, owner ? 100 : limit);
  const feed = all && {
    ...all,
    events: owner ? all.events.filter((e) => e.ownerDid === owner).slice(0, limit) : all.events,
  };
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
            <li key={`${item.source} ${item.time} ${i}`} className={tones[item.type]}>
              <span>{describe(item)}</span>
              <small>
                {DEMO_AGENT_DID && item.ownerDid === DEMO_AGENT_DID && (
                  <>
                    <strong>Arrhessa demo agent</strong> ·{" "}
                  </>
                )}
                <a href={`/verify/${item.passportId}`}>Passport {item.passportId}</a> ·{" "}
                <time dateTime={new Date(item.time).toISOString()}>{dateTime(item.time)}</time>
                {item.source === "api" && " · reported by the API, settles in a batch"}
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
