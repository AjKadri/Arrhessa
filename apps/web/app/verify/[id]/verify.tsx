"use client";

import { useEffect, useState } from "react";
import { ChainUnreachable, formatMec, httpContractClient, type Passport } from "@arrhessa/core";
import { MOCK_URL, SIMULATED } from "../../../lib/config.ts";
import { FeedList } from "../../../lib/feed.tsx";

// No key: anyone may read. packages/chain takes this place at integration.
const client = httpContractClient({ url: MOCK_URL });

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
              ? "Contract service unreachable. Trying again."
              : `There is no passport ${id}.`,
          ),
      );
    void check();
    const timer = setInterval(check, 5000);
    return () => clearInterval(timer);
  }, [id]);

  if (!passport) return <p>{problem || "Loading…"}</p>;
  const rows: [string, string][] = [
    ["Status", passport.status],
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
        <dl>
          {rows.map(([name, value]) => (
            <div key={name}>
              <dt>{name}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
      </section>
      <section>
        <h2>History</h2>
        <FeedList passport={passport.passport_id} limit={100} />
      </section>
    </>
  );
}
