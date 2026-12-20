import { FeedList } from "../../lib/feed.tsx";
import { Reveal } from "./reveal.tsx";
import { Explorer, LiveTotals, TryIt } from "./interactive.tsx";

const rows: [string, string, string, string][] = [
  ["Spending cap enforced on chain", "No", "No, the API keeps the balance", "Yes"],
  ["API is paid if the agent misbehaves", "No", "Yes, it was paid up front", "Yes, from the bond"],
  ["Owner accountable by verified identity", "No", "No", "Yes, a strike on the ME ID"],
  ["Strikes follow the owner, not the wallet", "No", "No", "Yes"],
  ["Agent is served without waiting for a transaction", "No", "Yes", "Yes"],
];

export function Comparison() {
  return (
    <Reveal>
      <div className="lp-table-wrap">
        <table className="lp-table">
          <thead>
            <tr>
              <th scope="col">What you get</th>
              <th scope="col">Agent with its own wallet</th>
              <th scope="col">Prepaid API keys</th>
              <th scope="col" className="lp-us">
                Arrhessa
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map(([what, a, b, c]) => (
              <tr key={what}>
                <th scope="row">{what}</th>
                <td data-label="Agent with its own wallet">{a}</td>
                <td data-label="Prepaid API keys">{b}</td>
                <td data-label="Arrhessa" className="lp-us">
                  {c}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="lp-muted lp-note">
        On testnet anyone can get a new ME ID, so a strike follows a test identity today. On a real
        network it would follow a verified person.
      </p>
    </Reveal>
  );
}

export function TryItSection() {
  return (
    <Reveal>
      <TryIt />
    </Reveal>
  );
}

export function Proof() {
  return (
    <Reveal>
      <LiveTotals />
      <div className="lp-evidence">
        <h3 className="lp-latest">Latest activity</h3>
        <FeedList limit={5} />
        <p>
          Passports, settlements and strikes are read from the deployed contract on the ME testnet,{" "}
          <code className="mono">me1uhezck…sky58y2</code>. Paid calls are reported by the demo APIs
          as they serve them, and reach the chain when they settle.
        </p>
        <ul>
          <li>
            A paid call settled:{" "}
            <Explorer hash="733178242FC493E961757BC5B5E791AB9D624D6E908758A14731A8361C77D8A2">
              transaction
            </Explorer>
          </li>
          <li>
            A rogue agent refused, struck and slashed:{" "}
            <Explorer hash="1063A3FE50498E57C1C14720951648E38CAF7E300960DD649DB3D2581D862D0B">
              transaction
            </Explorer>
          </li>
          <li>
            The 9 spec scenarios pass on testnet:{" "}
            <a
              href="https://github.com/AjKadri/Arrhessa/blob/main/packages/chain/runs/scenarios-2026-12-17T11-36-25-955Z.json"
              target="_blank"
              rel="noopener"
            >
              run record with 42 scenario transactions
            </a>
          </li>
        </ul>
        <p className="lp-muted">Built on the Meta Earth (ME) network testnet.</p>
      </div>
    </Reveal>
  );
}

const faq: [string, string][] = [
  [
    "What is a passport?",
    "A record on the contract for one agent: a budget it may spend, a bond that backs its promises, caps per call and per day, a list of APIs it may pay, and a revoke switch the owner holds. It belongs to a verified person (an ME ID).",
  ],
  [
    "Who pays if the agent overspends?",
    "The API is repaid from the bond, up to the allowance you gave it. The overspend is refused, and the owner's ME ID takes a strike.",
  ],
  [
    "Why not just give the agent a wallet?",
    "A wallet has no limit but its balance, no record of who is behind it, and nothing makes the agent pay an API it has used up. A passport has all three.",
  ],
  [
    "What happens at the third strike?",
    "It freezes the owner's whole ME ID, so every passport on it. APIs get 10 minutes to settle what they already served, and then the bond stops paying.",
  ],
  [
    "What is real, and what is not?",
    "This runs on the ME testnet with test MEC, which has no value. ME ID data is public by address, so make no privacy assumptions. The passport on this page's live card, the settlements and the strikes are read from the chain. Paid calls are counted by the demo APIs until they settle. The model answers come from a small hosted model.",
  ],
];

export function Faq() {
  return (
    <Reveal>
      <div className="lp-faq">
        {faq.map(([q, a]) => (
          <details key={q}>
            <summary>{q}</summary>
            <p>{a}</p>
          </details>
        ))}
      </div>
    </Reveal>
  );
}
