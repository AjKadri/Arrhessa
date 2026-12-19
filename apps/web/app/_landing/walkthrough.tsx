"use client";

import { useLayoutEffect, useRef, useSyncExternalStore, type ReactNode } from "react";
import { explorerTxUrl } from "@arrhessa/chain";
import gsap from "gsap";
import { ScrollTrigger } from "gsap/ScrollTrigger";

// Real runs on testnet, on the deployed contract: passport 3 (created, refused and slashed) and
// passport 2 (an ordinary paid call). Nothing here is invented.
const RUN = {
  created: "F4A480CB46D318FCC77C59C4E32AFAC6BF36C83D2C0F9D95BF223F26C31AE39E",
  // An ordinary paid call on passport 2, settled.
  settled: "733178242FC493E961757BC5B5E791AB9D624D6E908758A14731A8361C77D8A2",
  refused: "1063A3FE50498E57C1C14720951648E38CAF7E300960DD649DB3D2581D862D0B",
  payee: "me19s0ncswkfjkxptfw62jmhgzls6hpjr22gz5334",
  contract: "me1uhezckzgw0n6yzqth4vej6rtamrq0ytw4r9ar7jnsykn6k300lmsky58y2",
};

const Tx = ({ hash, children }: { hash: string; children: ReactNode }) => (
  <a href={explorerTxUrl(hash)} target="_blank" rel="noopener">
    {children}
  </a>
);

const steps: { title: string; text: string; screen: ReactNode }[] = [
  {
    title: "Give the agent a passport",
    text: "You set a budget, a bond, how much it may spend per call and per day, and which APIs it may pay. The agent gets its own key. You keep the revoke switch.",
    screen: (
      <>
        <h4>Create a passport</h4>
        <dl className="lp-dl">
          <div>
            <dt>Budget</dt>
            <dd className="mono">0.03 MEC</dd>
          </div>
          <div>
            <dt>Bond</dt>
            <dd className="mono">0.04 MEC</dd>
          </div>
          <div>
            <dt>Most per call</dt>
            <dd className="mono">0.01 MEC</dd>
          </div>
          <div>
            <dt>Most per day</dt>
            <dd className="mono">0.1 MEC</dd>
          </div>
          <div>
            <dt>Allowed</dt>
            <dd>Summarise, Translate (0.04 MEC credit each)</dd>
          </div>
        </dl>
        <p className="lp-proof">
          Passport 3, created on testnet · <Tx hash={RUN.created}>transaction</Tx>
        </p>
      </>
    ),
  },
  {
    title: "The API asks to be paid",
    text: "The agent calls a paid API. The API answers HTTP 402 with a price, who gets paid and which contract it is for.",
    screen: (
      <>
        <h4>POST /summarise</h4>
        <pre className="mono">{`HTTP/1.1 402 Payment Required
{
  "scheme": "arrhessa-iou-v1",
  "price": "1000000",
  "payee": "${RUN.payee.slice(0, 12)}…",
  "chain_id": "mechain_400-1",
  "contract": "${RUN.contract.slice(0, 12)}…"
}`}</pre>
      </>
    ),
  },
  {
    title: "It signs the next IOU, and is served",
    text: "The agent signs a running total it owes this API and retries. The API checks the signature and the passport, and answers at once. No transaction waits in the way.",
    screen: (
      <>
        <h4>Same call, with an IOU</h4>
        <pre className="mono">{`X-IOU: passport 2
payee ${RUN.payee.slice(0, 12)}…
seq 1 · cumulative 0.01 MEC
signature: signed by the agent's key`}</pre>
        <p className="lp-ok">HTTP 200: the summary comes back</p>
        <div className="lp-iou">
          <span>Owed to this API</span>
          <strong className="mono" data-counter>
            0.01 MEC
          </strong>
        </div>
      </>
    ),
  },
  {
    title: "IOUs settle on chain",
    text: "The API batches IOUs and settles them. The contract pays from the passport's budget. The transaction is public.",
    screen: (
      <>
        <h4>Settled</h4>
        <p className="lp-ok mono">0.01 MEC paid to the API</p>
        <p>
          Passport 2 budget left <span className="mono">0.49 MEC</span>
        </p>
        <p className="lp-proof">
          <Tx hash={RUN.settled}>Open the transaction on the explorer →</Tx>
        </p>
      </>
    ),
  },
  {
    title: "A rogue agent overspends",
    text: "It spends past what its passport allows, across two APIs. Each API checked only its own IOU. The contract refuses the second payment, records a strike on the owner's ME ID, and the API is paid from the bond.",
    screen: (
      <>
        <h4>Passport 3: second settlement</h4>
        <p className="lp-red mono">Refused: the agent spent more than the vault holds</p>
        <p className="lp-red mono">Strike 1 on the owner's ME ID</p>
        <p className="lp-ok mono">The API was paid 0.02 MEC from the bond</p>
        <p className="lp-proof">
          <Tx hash={RUN.refused}>Open the transaction on the explorer →</Tx>
        </p>
      </>
    ),
  },
];

const query = "(prefers-reduced-motion: reduce)";
function useReducedMotion(): boolean {
  return useSyncExternalStore(
    (on) => {
      const list = window.matchMedia(query);
      list.addEventListener("change", on);
      return () => list.removeEventListener("change", on);
    },
    () => window.matchMedia(query).matches,
    () => false,
  );
}

export function Walkthrough() {
  const reduced = useReducedMotion();
  const root = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    if (reduced || !root.current) return;
    gsap.registerPlugin(ScrollTrigger);
    const ctx = gsap.context(() => {
      const heads = gsap.utils.toArray<HTMLElement>(".lp-w-head");
      const screens = gsap.utils.toArray<HTMLElement>(".lp-w-screen");
      const dots = gsap.utils.toArray<HTMLElement>(".lp-w-dot");
      gsap.set([...heads.slice(1), ...screens.slice(1)], { autoAlpha: 0, y: 16 });
      const tl = gsap.timeline({
        defaults: { ease: "none" },
        scrollTrigger: {
          trigger: root.current,
          start: "top top",
          end: "+=350%",
          pin: true,
          scrub: 0.6,
          anticipatePin: 1,
        },
      });
      for (let i = 1; i < steps.length; i++) {
        tl.to([heads[i - 1]!, screens[i - 1]!], { autoAlpha: 0, y: -16, duration: 0.2 }, i - 0.12)
          .fromTo(
            [heads[i]!, screens[i]!],
            { autoAlpha: 0, y: 16 },
            { autoAlpha: 1, y: 0, duration: 0.2 },
            i - 0.02,
          )
          .to(dots[i - 1]!, { opacity: 0.3, duration: 0.15 }, i - 0.08)
          .to(dots[i]!, { opacity: 1, duration: 0.15 }, i - 0.02);
      }
      tl.to({}, { duration: 0.4 });
      gsap.set(dots.slice(1), { opacity: 0.3 });
    }, root);
    return () => ctx.revert();
  }, [reduced]);

  if (reduced) {
    return (
      <div className="lp-walk-static">
        {steps.map((step, i) => (
          <div key={step.title} className="lp-w-row">
            <div>
              <span className="lp-step">Step {i + 1}</span>
              <h3>{step.title}</h3>
              <p>{step.text}</p>
            </div>
            <div className="lp-frame">{step.screen}</div>
          </div>
        ))}
      </div>
    );
  }

  return (
    <div ref={root} className="lp-walk">
      <div className="lp-walk-inner">
        <div className="lp-w-heads">
          {steps.map((step, i) => (
            <div key={step.title} className="lp-w-head">
              <span className="lp-step">
                Step {i + 1} of {steps.length}
              </span>
              <h3>{step.title}</h3>
              <p>{step.text}</p>
            </div>
          ))}
          <div className="lp-w-dots" aria-hidden>
            {steps.map((step) => (
              <i key={step.title} className="lp-w-dot" />
            ))}
          </div>
        </div>
        <div className="lp-frame lp-w-frame">
          <div className="lp-frame-bar" aria-hidden>
            <i />
            <i />
            <i />
            <span className="mono">arrhessa · real runs on testnet</span>
          </div>
          <div className="lp-w-screens">
            {steps.map((step) => (
              <div key={step.title} className="lp-w-screen">
                {step.screen}
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
