# Arrhessa

**A spending passport for AI agents: a budget, a bond and a revoke switch, tied to a verified person's ME ID.**

**Live: [arrhessa.ajkadri.dev](https://arrhessa.ajkadri.dev)** (ME Network testnet, no real money)

Demo video (3 min): https://youtu.be/3JxFYf7hcKU

## Try it

The ME ID step takes a few minutes. While it does, look at a passport with history:
[passport 6](https://arrhessa.ajkadri.dev/verify/6) (a new user, struck and slashed) or
[passport 5](https://arrhessa.ajkadri.dev/verify/5) (an agent that pays for calls on a schedule).

1. Open [/app](https://arrhessa.ajkadri.dev/app) and press **Create a wallet**. Show the recovery
   phrase, write it down and confirm. It is a testnet wallet kept in your browser.
2. Press **Copy address and open the faucet**. On the faucet's **Testnet ME ID** tab, paste your
   address and apply. The app notices the ID by itself, usually within 2 to 4 minutes, and sends you
   0.25 test MEC, once per ME ID and for up to 16 new users a day. If it cannot, the same button
   takes you to the faucet for MEC.
3. Press **Create passport**. The defaults work.
4. Press **Run agent: 4 paid calls**. Each call is served at once and settles on chain shortly after.
5. Press **Run rogue agent**. The agent promises two APIs more than the passport allows. Watch the
   feed: the second payment is refused, your ME ID takes a strike and the API is paid from your bond.
6. Open **Public page for this passport** (`/verify/<id>`). Anyone can read it, signed out.

## The problem

People now run AI agents that pay for API calls, and handing an agent a funded wallet or a prepaid
key leaves nothing to stop it overspending and nobody to hold to account. The APIs that serve those
agents need to answer immediately, yet still be paid when an agent misbehaves. Arrhessa is for both:
the owner sets hard limits and can revoke at any time, and the API is backed by the owner's bond.

## How it works

```mermaid
sequenceDiagram
    participant Agent
    participant API
    participant Contract as Passport contract (ME Hub)
    Agent->>API: call
    API-->>Agent: 402: price, payee, contract
    Agent->>API: same call with a signed running IOU
    API->>Contract: check the passport
    API-->>Agent: served at once
    API->>Contract: settle the IOUs, in batches
    alt within the passport's limits
        Contract-->>API: paid in MEC from the budget
    else over a limit
        Contract-->>API: refused
        Contract->>Contract: strike on the owner's ME ID, bond slashed
        Contract-->>API: repaid from the bond
    end
```

An IOU is a running total ("I owe you this much as of call 7"), signed with the agent's key. Three
strikes freeze the ME ID. The exact bytes and rules are in [spec/](spec/README.md).

## Proof

- **Contract:** `me1uhezckzgw0n6yzqth4vej6rtamrq0ytw4r9ar7jnsykn6k300lmsky58y2` on testnet
  `mechain_400-1`, currently code 185 ([client config](packages/chain/src/config.ts)).
- **Headline run:** a person who had never used the product got from a new passport to a slash in
  **2 minutes 27 seconds** (passport 6):
  [created](https://www.explorer-testnet.me/transactions/9E351304ED323EBFC26254B4623D43199785AD20A1F06EE24D565C378C4ED4D9),
  [calls settled](https://www.explorer-testnet.me/transactions/1CD2C3C8F52CF0F700ABB3D4DB6244B8521BDC4E5286CF2EB3E2C8D66C66CB5C),
  [refused, struck, slashed](https://www.explorer-testnet.me/transactions/C0FC9FDAA3DEA741944328E8E7B30FDFB9921E4D3A97738CA9DABF69571C66FB).
  It ran on code 145, before the contract was upgraded in place at the same address.
- **Scenarios:** all nine scenarios in [spec/scenarios.json](spec/scenarios.json) pass on testnet
  against code 185, in 42 scenario transactions
  ([record](packages/chain/runs/scenarios-2026-12-17T11-36-25-955Z.json)).
- More in [docs/run-records.md](docs/run-records.md).

## ME Network features used

- **ME ID, read by the contract.** Creating a passport looks up the sender's ME ID on chain. Strikes
  are recorded against that ID, so a new wallet on the same ID does not clear them.
- **CosmWasm on ME Hub.** The budget, bond, caps, revoke switch and slashing all live in one
  contract.
- **MEC settlement.** APIs are paid, and repaid from the bond, in MEC.

## Repo map

| Folder | What is in it |
| --- | --- |
| [contracts/](contracts) | The CosmWasm passport contract (Rust) |
| [scripts/](scripts) | Contract build, deploy and testnet checks |
| [packages/](packages) | IOU encoding, chain client, agent SDK, HTTP 402 middleware, simulated contract |
| [apps/](apps) | Web app, demo APIs, indexer, scheduled demo agent, simulation server |
| [docs/](docs) | Run records and screenshots |
| [spec/](spec) | The interface both sides build against |

## Run it locally

You need Node 24 or later and git.

```bash
git clone https://github.com/AjKadri/Arrhessa.git
cd Arrhessa
corepack enable
pnpm install
pnpm test
```

`pnpm test` runs the whole payment flow, from the SDK through the 402 paywall to a simulated
contract, with no network or keys.

To run the app against the simulated contract, start these four, each in its own terminal, from the
repo root:

```bash
pnpm --filter @arrhessa/mock-server start
```

```bash
CONTRACT_MODE=mock SUMMARISE_PAYEE=me19s0ncswkfjkxptfw62jmhgzls6hpjr22gz5334 TRANSLATE_PAYEE=me1x6ycgn0wmhtxgw0p8vercu8uzsuqnrryt8lwnp pnpm --filter @arrhessa/demo-api start
```

```bash
CONTRACT_MODE=mock pnpm --filter @arrhessa/indexer start
```

```bash
CONTRACT_MODE=mock pnpm --filter @arrhessa/web dev
```

Then open <http://localhost:3000>. To see the paywall on its own:

```bash
curl -i -X POST http://127.0.0.1:8788/summarise -H "content-type: application/json" -d '{"text":"hello"}'
```

It answers `402 Payment Required` with the price and who to pay.

- The simulation still reads your ME ID and wallet balance from the real testnet, so `/app` needs a
  faucet ME ID and some faucet MEC, as above. No real MEC is spent.
- For paid calls to return a result, put `ANTHROPIC_API_KEY=...` in a `.env` file at the root before
  starting the demo API. Without one, calls are refused and not charged.
- Without `CONTRACT_MODE=mock` the services use the deployed contract. The demo API then needs a
  funded wallet of its own to settle; see [.env.example](.env.example).

## Limitations

- Testnet only.
- The contract can be upgraded by its admin.
- Test ME IDs are free, so a strike follows a test identity, not yet a person.
- The bond covers an API only up to the allowance the passport gives it.
- Paid calls are reported by the API until they settle on chain.
- Anyone can report equivocation (two amounts signed for one call), and the reporter reward goes to
  whoever reports it, not necessarily the API that was harmed.
- An owner who lowers a cap or removes an allowed API before that API has settled takes a strike,
  and the API can lose up to its allowance.
- The daily cap counts by the day of settlement: IOUs settled after midnight UTC count against the
  new day.
- The ME testnet pauses during its own upgrades (announced by @MetaEarthDevs): the faucet, explorer
  and transactions stop for a few hours. If the app says it can't reach the chain, check there first.
