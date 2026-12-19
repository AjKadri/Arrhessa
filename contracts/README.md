# contracts/

The CosmWasm passport contract (Rust).
Owned by Lane A.

| Crate | What it is |
|---|---|
| `gate0-did-probe` | Gate 0 probe: proves a contract on ME Hub can read an owner's ME ID and KYC level through the x/did Stargate query. Run it with `scripts/gate0`. |
| `arrhessa-iou` | The IOU's signed bytes, digest and low-S check (spec/iou.md), checked against spec/vectors.json. Used by the passport contract. |
| `arrhessa-passport` | The passport contract: create (checked against the owner's ME ID), deposit, caps, allowed payees, revoke, withdraw, `settle` and `report_equivocation`. `cargo test` runs all of spec/scenarios.json (set `ARRHESSA_SCENARIOS` to a copy until `spec` is merged). Testnet check in `scripts/passport`. |
