"use client";

import { useCallback, useEffect, useState } from "react";
import { formatMec, type MeId } from "@arrhessa/core";
import { DEMO_AGENT_DID, FAUCET_URL, SIMULATED } from "../../lib/config.ts";
import { slowMeId } from "../../lib/agent-run.ts";
import { balanceOf, meIdOf } from "../../lib/chain.ts";
import { load, save, saveOnce } from "../../lib/db.ts";
import { FeedList, useFeed } from "../../lib/feed.tsx";
import { newMnemonic, walletFrom, type Wallet } from "../../lib/wallet.ts";
import { Passports } from "./passports.tsx";
import { clock, useElapsed } from "./tx-status.tsx";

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
      <PhraseScreen
        phrase={phrase}
        confirm={() =>
          save("backup-confirmed", true).then(() => setSession({ state: "in", wallet }))
        }
      />
    );
  }
  return <Onboarding wallet={wallet} />;
}

/** The recovery phrase stays hidden until asked for, so a screen recording cannot catch it. */
function PhraseScreen({ phrase, confirm }: { phrase: string; confirm: () => void }) {
  const [shown, setShown] = useState(false);
  const [seen, setSeen] = useState(false);
  return (
    <section>
      <h2>Write down your recovery phrase</h2>
      <p>
        Recording your screen? Keep the phrase hidden until you have stopped. Anyone who sees it can
        use this wallet.
      </p>
      <p>
        {shown ? (
          <code>{phrase}</code>
        ) : (
          <code aria-label="Recovery phrase hidden">•••• •••• •••• •••• •••• ••••</code>
        )}
      </p>
      <button
        className="quiet"
        onClick={() => {
          setShown(!shown);
          setSeen(true);
        }}
      >
        {shown ? "Hide it again" : "Show my recovery phrase"}
      </button>
      <p>
        It is shown only until you confirm. It is stored in this browser without a password, so use
        this wallet for testnet only.
      </p>
      <button disabled={!seen} onClick={confirm}>
        I have written it down
      </button>
      {!seen && <p>Show the phrase and write it down first.</p>}
    </section>
  );
}

function Onboarding({ wallet }: { wallet: Wallet }) {
  const { address } = wallet;
  const [meId, setMeId] = useState<MeId | null>();
  const [balance, setBalance] = useState<bigint>();
  const [topup, setTopup] = useState("");
  const [waitRound, setWaitRound] = useState(0);

  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    async function check() {
      try {
        const [id, amount] = await Promise.all([meIdOf(address), balanceOf(address)]);
        if (stopped) return;
        setMeId(id);
        setBalance(amount);
      } catch {
        // The notice at the top of the page says why; this just tries again.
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
  // Claiming MEC by hand is only worth mentioning once our own top-up cannot pay.
  const [usedUp, setUsedUp] = useState(false);
  const askTopup = useCallback(async () => {
    setTopup("Sending you a little MEC…");
    // None of these is the user's doing, and the faucet for MEC can be down too.
    const byHand =
      "You can claim test MEC on the faucet's main tab. If that faucet is down, try again later.";
    const empty = `Our free top-up wallet is empty. Your wallet and ME ID are fine. ${byHand}`;
    const messages: Record<string, string> = {
      sent: "Sent. Waiting for the chain to show it.",
      already: `This address already had its top-up. If you have spent it: ${byHand}`,
      pending: "A top-up is on its way.",
      empty,
      // The chain refused the transfer.
      failed: `Our free top-up did not go through. Your wallet and ME ID are fine. ${byHand}`,
      daily_cap: `Our free top-ups are used up for today and start again at 00:00 UTC. ${byHand}`,
      not_configured: `Top-ups are not set up here. ${byHand}`,
    };
    const retry = "The top-up did not go through yet. Retry in a moment.";
    try {
      const response = await fetch("/api/topup", {
        method: "POST",
        body: JSON.stringify({ address }),
      });
      const { result } = (await response.json()) as { result: string };
      setTopup(messages[result] ?? retry);
      setUsedUp(["already", "empty", "failed", "daily_cap", "not_configured"].includes(result));
    } catch {
      setTopup(retry);
      setUsedUp(false);
    }
  }, [address]);
  useEffect(() => {
    if (needsTopup) void askTopup();
  }, [needsTopup, askTopup]);

  const faucet = () => {
    void navigator.clipboard.writeText(address).catch(() => {});
    window.open(FAUCET_URL, "_blank", "noopener");
    // The wait starts when the faucet is opened; the clock is remade to read the new start.
    void save(`meid-wait ${address}`, Date.now()).then(() => setWaitRound((n) => n + 1));
  };
  const ready = Boolean(meId) && (balance ?? 0n) > 0n;
  const mark = (done: boolean) => (done ? "✅" : "⬜");

  return (
    <>
      <section>
        <h2>Setup</h2>
        <p>
          {mark(true)} 1. Address created: <code>{address}</code>
        </p>
        <p>
          {mark(Boolean(meId))} 2. ME ID{" "}
          {meId ? `present (${meId.kycLevel})` : meId === null ? "not found yet" : "checking…"}
        </p>
        {!meId && (
          <>
            {meId === null && <MeIdWait key={waitRound} address={address} />}
            <p>
              Get your free test ME ID: on the faucet, open the <strong>Testnet ME ID</strong> tab,
              paste your address (already copied), Apply. You don&apos;t need to claim MEC: we send
              you 0.25 MEC as soon as your ME ID appears.
            </p>
            <button onClick={faucet}>Copy address and open the faucet</button>
          </>
        )}
        <p>
          {mark((balance ?? 0n) > 0n)} 3. Wallet balance:{" "}
          {balance === undefined ? "checking…" : `${formatMec(balance)} MEC`}
        </p>
        {needsTopup && (
          <>
            <p>{topup}</p>
            <button className="quiet" onClick={askTopup}>
              Retry top-up
            </button>
            {usedUp && (
              <button className="quiet" onClick={faucet}>
                Copy address and open the faucet
              </button>
            )}
          </>
        )}
      </section>
      {!meId && <Meanwhile />}
      {ready && <Passports wallet={wallet} did={meId!.did} />}
    </>
  );
}

/** How long the ME ID has been coming, and how long it usually takes. */
function MeIdWait({ address }: { address: string }) {
  const [since, setSince] = useState<number>();
  useEffect(() => {
    // Kept across reloads; the faucet button starts it over.
    saveOnce(`meid-wait ${address}`, Date.now())
      .then(setSince)
      .catch(() => setSince(Date.now()));
  }, [address]);
  return since === undefined ? null : <WaitClock since={since} address={address} />;
}

function WaitClock({ since, address }: { since: number; address: string }) {
  const seconds = useElapsed(since);
  const [copied, setCopied] = useState(false);
  return (
    <>
      <p role="status">
        <span className="spinner" aria-hidden /> Waiting for your ME ID: {clock(seconds)}. It
        usually takes 2–4 minutes, and this ticks by itself when it arrives.
      </p>
      {slowMeId(seconds) && (
        <div className="help">
          <p>
            <strong>Taking longer than usual?</strong> Check that this is the address you gave the
            faucet:
          </p>
          <p>
            <code>{address}</code>
          </p>
          <button
            className="quiet"
            onClick={() =>
              void navigator.clipboard.writeText(address).then(
                () => setCopied(true),
                () => setCopied(false),
              )
            }
          >
            {copied ? "Copied" : "Copy address"}
          </button>
          <p>
            <a href={FAUCET_URL} target="_blank" rel="noopener">
              Open the faucet
            </a>{" "}
            and use its <strong>Testnet ME ID</strong> tab. Check your connection too. This page
            keeps checking.
          </p>
        </div>
      )}
    </>
  );
}

/** Something real to look at while the ME ID reaches the chain: the demo agent at work. */
function Meanwhile() {
  const events = useFeed(undefined, 100).feed?.events ?? [];
  const mine = DEMO_AGENT_DID ? events.filter((e) => e.ownerDid === DEMO_AGENT_DID) : events;
  const newest = mine[0]?.passportId;
  return (
    <section>
      <h2>
        {DEMO_AGENT_DID
          ? "Meanwhile: the Arrhessa demo agent, live"
          : "Meanwhile: recent passport activity"}
      </h2>
      {SIMULATED && (
        <p>
          <strong>Simulated contract</strong> data.
        </p>
      )}
      <FeedList limit={8} {...(DEMO_AGENT_DID && { owner: DEMO_AGENT_DID })} />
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
