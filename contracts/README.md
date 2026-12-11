# contracts/

The CosmWasm passport contract (Rust).
Owned by Lane A.

| Crate | What it is |
|---|---|
| `gate0-did-probe` | Gate 0 probe: proves a contract on ME Hub can read an owner's ME ID and KYC level through the x/did Stargate query. Run it with `scripts/gate0`. |
| `arrhessa-passport` | The passport contract. Step 1 so far: create (checked against the owner's ME ID), deposit, caps, allowed payees, revoke, withdraw. `settle` and `report_equivocation` come next. Testnet check in `scripts/passport`. |
