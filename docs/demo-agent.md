# The Arrhessa demo agent

A real agent that uses the product on a schedule, so the live feed and the landing page always
have recent history. It is an ordinary user: its owner is a verified ME ID, its passport is on the
contract, and every payment is a signed IOU that settles on chain.

- **Passport:** owned by the team wallet. Budget 0.5 MEC, bond 0.2 MEC, at most 0.01 MEC a call and
  0.3 MEC a day. The vault is topped up when it runs low.
- **Paid calls:** two an hour from 07:00 to 18:59 UTC, alternating between the two demo APIs.
- **Rogue run:** once a day, on a small passport of its own (0.03 MEC budget, 0.04 MEC bond). The
  agent signs IOUs the vault cannot cover together, the contract refuses the second, a strike lands
  on the owner's ME ID and the bond repays that API. The third strike freezes an ME ID, so the run
  stops after two strikes.
- **Labelled** "Arrhessa demo agent" in the feed, by the owner's ME ID.

Run it with `pnpm --filter @arrhessa/demo-agent setup` once, then `pnpm --filter
@arrhessa/demo-agent start`. `pnpm --filter @arrhessa/demo-agent costs` prints what it spent each
day.

## What it costs

| Per day | MEC |
| --- | --- |
| 24 paid calls at 0.01 MEC (paid to the APIs) | 0.24 |
| Settling those calls, gas from the settler wallet (about 24 transactions at 0.0004) | 0.01 |
| Passport creation, top-up, revoke and withdraw gas, team wallet | under 0.002 |

A week is about 1.75 MEC, of which about 1.68 MEC is spent on paid calls. Bonds and unspent vault
budget come back to the team wallet when a passport is revoked and withdrawn.
