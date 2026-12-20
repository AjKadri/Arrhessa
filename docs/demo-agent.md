# The Arrhessa demo agent

A real agent that uses the product on a schedule, so the live feed and the landing page always
have recent history. It is an ordinary user: its owner is a verified ME ID, its passport is on the
contract, and every payment is a signed IOU that settles on chain.

- **Passport:** owned by the team wallet. Budget 0.5 MEC, bond 0.2 MEC, at most 0.01 MEC a call and
  0.3 MEC a day. The vault is topped up when it runs low.
- **Paid calls:** one, hourly, 07:00 to 18:00 UTC, alternating between the two demo APIs.
- **Rogue run:** on a small passport of its own (0.03 MEC budget, 0.04 MEC bond), the agent signs
  IOUs the vault cannot cover together, the contract refuses the second, a strike lands on the
  owner's ME ID and the bond repays that API. The third strike freezes an ME ID, so the schedule
  stops at two. The team's ME ID has two, and the live agent has this turned off.
- **Labelled** "Arrhessa demo agent" in the feed, by the owner's ME ID.

Run it with `pnpm --filter @arrhessa/demo-agent setup` once, then `pnpm --filter
@arrhessa/demo-agent start`. `pnpm --filter @arrhessa/demo-agent costs` prints what it spent each
day.

## What it costs

| Per day | MEC |
| --- | --- |
| 12 paid calls at 0.01 MEC (paid to the APIs), from the team wallet's vault | 0.12 |
| Settling those calls, gas from the settler wallet (about 12 transactions at 0.0004) | 0.005 |
| Vault top-up gas, team wallet (one deposit about every four days) | under 0.0002 |

To keep it running to Jan 15: Dec 21 to Jan 15 is 26 days, and 26 × 0.12 = **3.12 MEC** of paid
calls. About 7 MEC in the team wallet covers that with room to spare (7 ÷ 0.12 is 58 days). The
agent moves 0.5 MEC into the vault when it runs low, as long as the wallet keeps 0.1 MEC for gas.
Bonds and unspent vault budget come back to the team wallet when a passport is revoked and
withdrawn.

## Watching the wallets

Once an hour the agent reads the top-up wallet (warns below 1.5 MEC) and the team wallet (warns
below 1 MEC). A warning is a `BALANCE WARNING` line in its log. The last check is at
`http://127.0.0.1:8799/status` on the machine it runs on, and nothing proxies to it. Set
`TOPUP_ADDRESS` to the top-up wallet's public address. With `NTFY_TOPIC` set, each warning also
goes to a phone through [ntfy.sh](https://ntfy.sh), at most once in 6 hours for each wallet.
`main.ts test-alert` sends a test message.

The top-up wallet gives each new ME ID 0.25 MEC, once, up to 4 MEC (16 new users) a day.
