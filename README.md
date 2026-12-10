# Arrhessa

A verified human (ME ID) gives their AI agent a passport (budget, bond, spending caps, allowed APIs, revoke switch) held in a CosmWasm contract on the ME Hub. APIs charge per call over HTTP 402 and are paid with signed running IOUs that settle in MEC. Objective violations are refused on-chain, recorded as strikes against the owner's ME ID, and slash the bond to repay the API.

In active development for HARBOR (MetaEarth Hackathon 2026).

## Repo layout

| Folder | Contents |
|---|---|
| `contracts/` | CosmWasm passport contract (Rust) |
| `scripts/` | Deploy and testnet scripts |
| `packages/` | Core (IOU encoding), mock, chain client, agent SDK, 402 middleware |
| `apps/` | Web (landing, `/app`, `/verify/:id`), demo API, indexer |
| `docs/` | Public docs and run records |
| `spec/` | Shared interface between the chain and product code |
