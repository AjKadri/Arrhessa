# Passport contract on ME testnet

Lane A, step 1 of the passport contract: the basics. `contracts/arrhessa-passport` can create a
passport (checked against the owner's ME ID, the way Gate 0 proved works), take deposits, change
caps and the allowed payee list, revoke, and withdraw after the 10-minute grace period.
The contract also has `settle` and `report_equivocation`, checked locally against all of
spec/scenarios.json; running those scenarios on testnet comes next.

## Pass criteria

`npm run basics` runs these on `mechain_400-1` with your testnet wallet:

| Check | What it proves |
|---|---|
| P1 create_passport | The passport holds your DID and KYC level as the REST API shows them, plus the funds, caps, agent key and payees you sent |
| P2 passport_by_did | Your DID lists the new passport |
| P3 deposit | Top-ups land in the budget and the bond |
| P4 set_caps | Caps change, and a daily cap below the per-call cap is refused |
| P5 set_allowed | The payee list is replaced, and `verify` agrees |
| P6 revoke | Status turns `revoked`; withdraw is refused before revoke and during the grace period |
| P7 withdraw | After 10 minutes the whole budget and bond come back to you |
| P8 withdraw twice | The second withdraw is refused |

The run locks 0.032 MEC and gets it all back; you only pay gas. It takes about 11 minutes, most of
it waiting out the grace period. Exit code 0 is a pass, 1 a fail, 2 inconclusive (no ME ID).

## Run it (Windows PowerShell)

Same setup as Gate 0: Node 20.12+, Rust via rustup, and the testnet mnemonic file you made then
(`C:\Users\<you>\.config\arrhessa\lane-a.mnemonic`). Set `PASSPORT_KEY_FILE` to use another file.
The scripts never print the words.

```powershell
cd scripts\passport
npm install
npm run build      # Rust 1.81 + wasm-opt; prints the wasm's sha256
npm run address    # owner, two payee addresses and the agent key, all from your one mnemonic
npm run deploy     # stores and instantiates the contract, writes deployment.json
npm run basics     # runs P1-P8, writes runs\basics-<time>.json
```

Only the owner address needs MEC and a testnet ME ID; the payees and the agent receive nothing in
this run. Set `MIN_KYC_LEVEL` before `deploy` if the contract should refuse ME IDs below a KYC
level (default: any active ME ID).

Config comes from the repo root `.env`, falling back to the testnet endpoints in `AGENTS.md`, as
in Gate 0.

## Build notes

Same rules as Gate 0: Rust 1.81 and `wasm-opt -Oz --signext-lowering`, because ME Hub's wasmd 0.43
refuses newer wasm features. Local tests:

```powershell
cd contracts\arrhessa-passport
cargo +1.81.0 test --locked
```
