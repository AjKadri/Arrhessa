"use client";

import { useEffect, useState } from "react";
import { formatMec, type Passport } from "@arrhessa/core";
import { useFeed, type FeedItem } from "./feed.tsx";
import { dateTime, passportView, type PassportView } from "./passport-state.ts";

/** Seconds added to the countdown, because the chain's clock runs a block behind this one. */
const BLOCK_LAG = 5;

export interface LiveView extends PassportView {
  /** Seconds until withdraw opens. Zero when it is open, or when the time is not known. */
  wait: number;
  /** The activity feed cannot be read, or cannot read the chain. */
  feedDown: boolean;
  /** A revoke has gone unexplained by the feed for a minute. */
  waitedLong: boolean;
  withdrawn?: { budget: string; bond: string } | undefined;
  /** This passport's own history, and whether it has been read yet. */
  events: FeedItem[];
  ready: boolean;
}

/** The passport's state, from its own history and any freeze on its owner's other passports. */
export function usePassportView(passport: Passport): LiveView {
  const history = useFeed(passport.passport_id, 200);
  const own = history.feed?.events ?? [];
  const recent = useFeed(undefined, 200).feed?.events ?? [];
  const view = passportView(passport, [...own, ...recent]);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const wait = view.opensAt ? Math.max(0, Math.ceil((view.opensAt - now) / 1000) + BLOCK_LAG) : 0;
  const unexplained = view.screen !== "withdrawn" && view.revoked && view.opensAt === undefined;
  const [waitedLong, setWaitedLong] = useState(false);
  useEffect(() => {
    if (!unexplained) return;
    const timer = setTimeout(() => setWaitedLong(true), 60_000);
    return () => clearTimeout(timer);
  }, [unexplained]);
  const out = own.find((e) => e.type === "withdrawn")?.attributes;
  return {
    ...view,
    wait,
    events: own,
    ready: history.feed !== undefined || history.down,
    feedDown: history.down || (history.feed?.unreachable.length ?? 0) > 0,
    waitedLong,
    withdrawn: out && { budget: out["budget"]!, bond: out["bond"]! },
  };
}

const clock = (seconds: number) =>
  `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;

/** One plain statement of where the passport stands and what happens next. */
export function StateNote({ view, owner }: { view: LiveView; owner: boolean }) {
  const { screen, revoked, wait, opensAt, withdrawn } = view;
  const countdown = !revoked ? null : wait > 0 ? (
    <p role="timer">
      {owner ? "You can withdraw in " : "The owner can withdraw in "}
      <strong className="countdown">{clock(wait)}</strong>
      {opensAt ? ` (${dateTime(opensAt)})` : ""}. Until then APIs collect what they already earned.
    </p>
  ) : (
    <p>
      {opensAt
        ? owner
          ? "The wait is over: you can withdraw what is left."
          : "The wait is over: the owner can withdraw what is left."
        : "Withdraw opens 10 minutes after the revoke."}
    </p>
  );

  if (screen === "active") return null;
  if (screen === "withdrawn") {
    return (
      <div className="state">
        <p>
          <strong>Closed.</strong> Nothing is left in this passport.
          {withdrawn &&
            ` ${formatMec(withdrawn.budget)} MEC of budget and ${formatMec(withdrawn.bond)} MEC of bond went back to the owner.`}
        </p>
      </div>
    );
  }
  if (screen === "frozen") {
    return (
      <div className="warning state">
        <p>
          <strong>Frozen.</strong> {owner ? "Your" : "The owner's"} ME ID has three strikes, so no
          agent on it can pay, and it cannot open another passport. This cannot be undone.
        </p>
        {owner && !revoked && (
          <p>To get back what is left, revoke this passport and then wait 10 minutes.</p>
        )}
        {countdown}
      </div>
    );
  }
  return (
    <div className="state">
      <p>
        <strong>Revoked.</strong> The agent can no longer make paid calls.
      </p>
      {countdown}
    </div>
  );
}
