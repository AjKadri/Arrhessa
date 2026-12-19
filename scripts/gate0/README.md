# Gate 0: can the passport contract read ME ID on the Hub?

Lane A, task A1 (the "Did query test"). The passport contract lives on the ME Hub and resolves the
owner's ME ID with the x/did Stargate query `/metaearth.did.Query/Did`. If a contract can't make
that query, the Hub-vs-RollApp question reopens and the frozen interface may change. This gate
answers it before the real contract is built.

The probe contract is `contracts/gate0-did-probe`. It has no state beyond the last check and
holds no funds.

## Pass criteria

All four must pass on `mechain_400-1`, with a wallet that holds a testnet ME ID:

| Check | What it proves |
|---|---|
| G0.1 query | A contract query reads the owner's DID, status and KYC level, and they match the REST API |
| G0.2 raw | The chain's reply format is recorded, so the passport contract parses the right thing |
| G0.3 execute | The same read works inside a transaction (`create_passport` needs this) |
| G0.4 no ME ID | An address without an ME ID comes back as a clean "not found", not a refused query |

If G0.1 or G0.3 comes back `system_error`, the chain refused the Stargate query itself: the gate
fails and the Hub-vs-RollApp question reopens.

## Run it

Needs Node 20.12+, Rust via rustup, and a testnet wallet with a little MEC and a testnet ME ID.

```bash
cd scripts/gate0
npm install
npm run build            # Rust 1.81 + wasm-opt; prints the wasm's sha256
```

Put your testnet wallet's mnemonic in a file outside the repo (one line), readable only by you:

```bash
mkdir -p ~/.config/arrhessa
nano ~/.config/arrhessa/lane-a.mnemonic    # paste the words, save
chmod 600 ~/.config/arrhessa/lane-a.mnemonic
```

Use a throwaway testnet wallet, never one that holds real funds. Set `GATE0_KEY_FILE` to use
another path. The scripts never print the words.

```bash
npm run address          # your me1... address
npm run chain            # chain id, prefix, denom, upload rule, your ME ID over REST
```

If `chain` shows no ME ID for your address, open the faucet (`mec.me/en-US/faucet`), claim MEC,
and issue a Real-Person or Advanced identity in its **Testnet ME ID** tab. Then:

```bash
npm run deploy           # stores and instantiates the probe, writes deployment.json
npm run run-gate         # runs G0.1-G0.4, writes runs/gate0-<time>.json
```

Exit code 0 is a pass, 1 a fail, 2 inconclusive (no ME ID on the wallet yet).

Config comes from the repo root `.env` (`CHAIN_ID`, `RPC_URL`, `REST_URL`, `DENOM`,
`BECH32_PREFIX`), falling back to the testnet endpoints in `AGENTS.md`. Denom and prefix are read
from the chain when unset. `GAS_PRICE` defaults to `0.1<denom>`.

## Build notes

ME Hub runs wasmd 0.43 / wasmvm 1.4. It refuses wasm with bulk-memory, reference types or float
instructions, which newer Rust emits, so `build.mjs` pins Rust 1.81 and runs
`wasm-opt --signext-lowering`. To check a build the way the chain will:

```bash
cargo +1.81.0 install cosmwasm-check --version 1.5.11 --locked
cosmwasm-check --available-capabilities iterator,staking,stargate,cosmwasm_1_1,cosmwasm_1_2,cosmwasm_1_3,cosmwasm_1_4 \
  ../../contracts/gate0-did-probe/artifacts/gate0_did_probe.wasm
```
