"use client";

import { useCallback, useEffect, useState } from "react";
import { formatMec, readBalance, readMeId, type MeId } from "@arrhessa/core";
import { DENOM, FAUCET_URL, REST_URL, SIMULATED } from "../../lib/config.ts";
import { load, save, saveOnce } from "../../lib/db.ts";
import { FeedList, useFeed } from "../../lib/feed.tsx";
import { newMnemonic, walletFrom, type Wallet } from "../../lib/wallet.ts";
import { Passports } from "./passports.tsx";

type Session =
  { state: "loading" } | { state: "out" } | { state: "in"; wallet: Wallet; phrase?: string };

export default function AppPage() {
  const [session, setSession] = useState<Session>({ state: "loading" });
  const [error, setError] = useState("");

  const open = useCallback(async (mnemonic: string) => {
    const confirmed = await load<boolean>("backup-confirmed");
    setSession({
      state: "in",
      wallet: await walletFrom(mnemonic),
      ...(!confirmed && { phrase: mnemonic }),
    });
  }, []);

  useEffect(() => {
    load<string>("mnemonic")
      .then((saved) => (saved ? open(saved) : setSession({ state: "out" })))
      .catch(() => setError("This browser is not letting the page store data."));
  }, [open]);

  const create = () =>
    saveOnce("mnemonic", newMnemonic())
      .then(open)
      .catch(() => setError("Could not save a wallet in this browser."));

  if (error) return <p className="error">{error}</p>;
  if (session.state === "loading") return <p>Loading…</p>;
  if (session.state === "out") {
    return (
      <section>
        <h1>Give your agent a passport</h1>
        <p>
          Start with a wallet kept in this browser. Nothing to install. Meta Earth Wallet sign-in is
          not available yet.
        </p>
        <button onClick={create}>Create a wallet</button>
      </section>
    );
  }

  const { wallet, phrase } = session;
  if (phrase) {
    return (
      <section>
        <h2>Write down your recovery phrase</h2>
        <p>
          <code>{phrase}</code>
        </p>
        <p>
          It is shown only until you confirm. It is stored in this browser without a password, so
          use this wallet for testnet only.
        </p>
        <button
          onClick={() =>
            save("backup-confirmed", true).then(() => setSession({ state: "in", wallet }))
          }
        >
          I have written it down
        </button>
      </section>
    );
  }
  return <Onboarding wallet={wallet} />;
}

function Onboarding({ wallet }: { wallet: Wallet }) {
  const { address } = wallet;
  const [meId, setMeId] = useState<MeId | null>();
  const [balance, setBalance] = useState<bigint>();
  const [unreachable, setUnreachable] = useState(false);
  const [topup, setTopup] = useState("");
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    async function check() {
      try {
        const [id, amount] = await Promise.all([
          readMeId(REST_URL, address),
          readBalance(REST_URL, address, DENOM),
        ]);
        if (stopped) return;
        setMeId(id);
        setBalance(amount);
        setUnreachable(false);
      } catch {
        if (!stopped) setUnreachable(true);
      }
      if (!stopped) timer = setTimeout(check, 4000);
    }
    void check();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [address]);

  // Safe to ask again after a reload: the server pays each address once.
  const needsTopup = Boolean(meId) && balance === 0n;
  const askTopup = useCallback(async () => {
    setTopup("Sending you a little MEC…");
    const messages: Record<string, string> = {
      sent: "Sent. Waiting for the chain to show it.",
      already: "This address already had its top-up.",
      pending: "A top-up is on its way.",
      daily_cap: "Today's top-ups are used up. Use the faucet.",
      not_configured: "Top-ups are not set up here. Use the faucet.",
    };
    try {
      const response = await fetch("/api/topup", {
        method: "POST",
        body: JSON.stringify({ address }),
      });
      const { result } = (await response.json()) as { result: string };
      setTopup(messages[result] ?? "The top-up did not go through. Retry or use the faucet.");
    } catch {
      setTopup("The top-up service is unreachable. Retry or use the faucet.");
    }
  }, [address]);
  useEffect(() => {
    if (needsTopup) void askTopup();
  }, [needsTopup, askTopup]);

  const faucet = () => {
    navigator.clipboard.writeText(address).then(
      () => setCopied(true),
      () => setCopied(false),
    );
    window.open(FAUCET_URL, "_blank", "noopener");
  };
  const ready = Boolean(meId) && (balance ?? 0n) > 0n;
  const mark = (done: boolean) => (done ? "✅" : "⬜");

  return (
    <>
      <section>
        <h2>Setup</h2>
        {unreachable && <p className="error">Chain unreachable. Trying again.</p>}
        <p>
          {mark(true)} 1. Address created: <code>{address}</code>
        </p>
        <p>
          {mark(Boolean(meId))} 2. ME ID{" "}
          {meId ? `present (${meId.kycLevel})` : meId === null ? "not found yet" : "checking…"}
        </p>
        {!meId && (
          <>
            <button onClick={faucet}>Copy address and open the faucet</button>
            <p>
              {copied && "Address copied. "}Choose the <strong>Testnet ME ID</strong> tab. The
              faucet may ask for a bot check. Your ME ID can take a few minutes to appear; keep this
              tab open and it ticks by itself.
            </p>
          </>
        )}
        <p>
          {mark((balance ?? 0n) > 0n)} 3. Wallet balance:{" "}
          {balance === undefined ? "checking…" : `${formatMec(balance)} MEC`}
        </p>
        {needsTopup && (
          <>
            <p>{topup}</p>
            <button onClick={askTopup}>Retry top-up</button>
            <button onClick={faucet}>Copy address and open the faucet</button>
          </>
        )}
      </section>
      {!meId && <Meanwhile />}
      {ready && <Passports wallet={wallet} did={meId!.did} />}
    </>
  );
}

/** Something real to look at while the ME ID reaches the chain. */
function Meanwhile() {
  const newest = useFeed(undefined, 1).feed?.events[0]?.passportId;
  return (
    <section>
      <h2>Meanwhile: recent passport activity</h2>
      {SIMULATED && (
        <p>
          <strong>Simulated contract</strong> data.
        </p>
      )}
      <FeedList limit={8} />
      {newest && (
        <p>
          <a href={`/verify/${newest}`} target="_blank" rel="noopener">
            See what an API can check about passport {newest}
          </a>
        </p>
      )}
    </section>
  );
}
