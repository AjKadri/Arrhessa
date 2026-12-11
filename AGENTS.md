# Arrhessa — agent instructions

Arrhessa lets a verified human (ME ID) give their AI agent a **passport** (budget, bond, caps, allowed APIs, revoke switch) held in a CosmWasm contract on the ME Hub. APIs charge per call over HTTP 402 and are paid with signed running IOUs that settle in MEC. Objective violations are refused on-chain, recorded as strikes against the owner's DID, and slash the bond to repay the API.

Built for HARBOR (MetaEarth Hackathon 2026). Submission deadline: **Dec 21, 15:59 UTC**.

## Two lanes, one seam

| Path | Owner | Rule |
|---|---|---|
| `contracts/`, `scripts/` | Lane A (chain, Rust) | Lane B never edits these |
| `packages/`, `apps/`, `docs/` | Lane B (product, TS) | Lane A never edits these |
| `spec/` | Both | Any change needs sign-off from both people in the PR |

`spec/` is the contract between the lanes: IOU byte layout, contract messages and events, the HTTP 402 challenge and header, slashing rules, `vectors.json` and `scenarios.json`. If the code and `spec/` disagree, the code is wrong. If `spec/` looks wrong, stop and raise it; don't work around it.

## Branches

- Lane A works on `lane-a`, Lane B on `lane-b`. Each pushes only to its own branch.
- Both lanes merge into `main` later, together, at integration (P3) and again before submission.
- `spec/` changes go on their own branch, `spec`, and are merged into both lane branches once both people approve, so the two copies never drift apart.
- Never push to `main` or to the other lane's branch.

## Rules for every task

- **Done means checked.** No task is reported done without the output of its acceptance check (test run, command output, screenshot of the flow). An agent's own summary is not evidence.
- **One feature end to end before the next.** Unfinished features stay on a branch; never merge something half-working to make the product look bigger.
- **Real users, no special paths.** Anyone, judges included, signs in and uses the product as themselves. No judge-only buttons, setup codes, seeded accounts or demo-only routes.
- **The mock and the contract must both pass `spec/scenarios.json`.** `spec/vectors.json` is the source of truth for IOU encoding and signatures.
- Commit small and often with Conventional Commits (`feat(sdk): …`, `fix(middleware): …`). **No `Co-Authored-By` or other AI attribution trailers.**
- Never commit secrets. Keys and RPC credentials live in `.env` (gitignored); `.env.example` lists the names.
- Public docs (README, AI_USAGE.md) stay high-level about how the team works.

## ME Network facts (verified Nov 29, testnet `mechain_400-1`)

- RPC `https://beta-hub-26657.explorer-testnet.me` · REST `https://beta-hub-1317.explorer-testnet.me` (CORS allowed) · Explorer `www.explorer-testnet.me`
- `BECH32_PREFIX=me`
- **MEC has 8 decimals** (the docs say 6; they are wrong). Read the denom and the bech32 prefix from the chain; don't guess them.
- The ME JS SDK was removed from npm. Use CosmJS against RPC/REST directly.
- ME ID lookup over REST: `/metaearth/did/did?address=<addr>`.
- Faucet: `mec.me/en-US/faucet` gives 2 MEC/address/day, and its **Testnet ME ID** tab issues Real-Person or Advanced test identities to any address.
- ME Pass login needs an app review we can't get in time. Don't build on it.
- ME ID data is publicly readable by address. Make no privacy claims.
