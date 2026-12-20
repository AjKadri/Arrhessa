"use client";

import { Fragment, useEffect, useState } from "react";
import { ChainUnreachable, formatMec, type Passport } from "@arrhessa/core";
import { INDEXER_URL, SIMULATED } from "../../../lib/config.ts";
import { contractClient } from "../../../lib/contract.ts";
import { FeedList } from "../../../lib/feed.tsx";
import { StateNote, usePassportView } from "../../../lib/state-note.tsx";

// No key: anyone may read.
const client = contractClient();

export function Verify({ id }: { id: string }) {
  const [passport, setPassport] = useState<Passport>();
  const [problem, setProblem] = useState("");

  useEffect(() => {
    const check = () =>
      client.passport(id).then(
        (found) => {
          setPassport(found);
          setProblem("");
        },
        (error) =>
          setProblem(
            error instanceof ChainUnreachable
              ? `Loading passport ${id}…`
              : `There is no passport ${id}.`,
          ),
      );
    void check();
    const timer = setInterval(check, 5000);
    return () => clearInterval(timer);
  }, [id]);

  if (!passport) return <p>{problem || "Loading…"}</p>;
  return <Found passport={passport} problem={problem} />;
}

function Found({ passport, problem }: { passport: Passport; problem: string }) {
  const view = usePassportView(passport);
  const rows: [string, string][] = [
    ["Status", view.screen],
    ["Budget left", `${formatMec(passport.budget_remaining)} MEC`],
    ["Bond", `${formatMec(passport.bond)} MEC`],
    ["Strikes against this owner", String(passport.strikes)],
    ["Most per call", `${formatMec(passport.per_call_cap)} MEC`],
    ["Most per day", `${formatMec(passport.daily_cap)} MEC`],
    ["Owner ME ID", passport.owner_did],
    ["Verification level", passport.kyc_level],
  ];
  return (
    <>
      {problem && <p className="error">{problem}</p>}
      <section>
        <h1>Passport {passport.passport_id}</h1>
        {SIMULATED && (
          <p>
            <strong>Simulated contract</strong> This passport and its MEC are not on chain.
          </p>
        )}
        <StateNote view={view} owner={false} />
        <dl>
          {rows.map(([name, value]) => (
            <div key={name}>
              <dt>{name}</dt>
              <dd
                className={
                  name === "Status"
                    ? `status-${value}`
                    : name.startsWith("Strikes") && passport.strikes
                      ? "struck"
                      : undefined
                }
              >
                {value}
              </dd>
            </div>
          ))}
        </dl>
        {passport.strikes > 0 && <StrikeSources passport={passport} />}
      </section>
      <section>
        <h2>History</h2>
        <FeedList passport={passport.passport_id} limit={100} />
      </section>
    </>
  );
}

/** Strikes belong to the ME ID, so this passport's own history may not show them. */
function StrikeSources({ passport }: { passport: Passport }) {
  const { owner_did: did, strikes } = passport;
  const [from, setFrom] = useState<string[]>([]);
  useEffect(() => {
    let stopped = false;
    fetch(`${INDEXER_URL}/strikes?${new URLSearchParams({ did })}`)
      .then((r) => r.json())
      .then((body: { events: { passportId: string }[] }) => {
        if (!stopped) setFrom([...new Set(body.events.map((e) => e.passportId))]);
      })
      // The sentence still stands without the links.
      .catch(() => {});
    return () => {
      stopped = true;
    };
  }, [did, strikes]);
  return (
    <p>
      Strikes are on the owner&apos;s ME ID, counted across all their passports.
      {from.length > 0 && " These came from "}
      {from.map((id, i) => (
        <Fragment key={id}>
          {i > 0 && (i === from.length - 1 ? " and " : ", ")}
          <a href={`/verify/${id}`}>passport {id}</a>
        </Fragment>
      ))}
      {from.length > 0 && "."}
    </p>
  );
}
