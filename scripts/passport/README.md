# Passport contract on ME testnet

Lane A, step 1 of the passport contract: the basics. `contracts/arrhessa-passport` can create a
passport (checked against the owner's ME ID, the way Gate 0 proved works), take deposits, change
caps and the allowed payee list, revoke, and withdraw after the 10-minute grace period.
The contract also has `settle` and `report_equivocation`, checked locally against all of
spec/scenarios.json, and `npm run scenarios` runs those same 9 scenarios on testnet.

## Pass criteria

`npm run basics` runs these on `mechain_400-1` with your testnet wallet:

| Check | What it proves |
|---|---|
| P1 create_passport | The passport holds your DID and KYC level as the REST API shows them, plus the funds, caps, agent key and payees you sent, and the `wasm-passport_created` event names it (so run it after the 0.2 upgrade) |
| P2 passport_by_did | Your DID lists the new passport |
| P3 deposit | Top-ups land in the budget and the bond |
| P4 set_caps | Caps change, and a daily cap below the per-call cap is refused |
| P5 set_allowed | The payee list is replaced, and `verify` agrees |
| P6 revoke | Status turns `revoked`; withdraw is refused before revoke and during the grace period |
| P7 withdraw | After 10 minutes the whole budget and bond come back to you, counted from the withdraw's own transfer |
| P8 withdraw twice | The second withdraw is refused |

The run locks 0.032 MEC and gets it all back; you only pay gas. It takes about 11 minutes, most of
it waiting out the grace period. Exit code 0 is a pass, 1 a fail, 2 inconclusive (no ME ID). A
"refused" check passes only when the contract refuses with the error it should give; any other
error, such as a dropped connection, stops the run instead.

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
in Gate 0. Besides the names in `.env.example`, these scripts read:

| Variable | What it does |
|---|---|
| `GAS_PRICE` | Gas price, such as `2000umec`; read from the chain when empty |
| `MIN_KYC_LEVEL` | Lowest KYC level `deploy` sets in the contract; unset means no minimum (any active ME ID) |
| `PASSPORT_KEY_FILE` | Mnemonic file to use instead of `~/.config/arrhessa/lane-a.mnemonic` |
| `SCALE`, `ONLY` | Divide the scenario amounts; run only the named scenarios |
| `ARRHESSA_SCENARIOS`, `ARRHESSA_VECTORS` | Copies of the spec files, when this branch has none |

## Spec scenarios on testnet

`npm run scenarios` runs all 9 scenarios in spec/scenarios.json against the deployed code and
saves every transaction hash to `runs\scenarios-<time>.json`. For each scenario it:

- instantiates a fresh contract, so every passport is id 1, as the scenarios expect;
- uses your owner address as `ada` and four new addresses from your mnemonic (#10 onwards) as
  `summarise`, `translate`, `stranger` and `reporter`, so no two scenarios share a payee;
- signs each IOU with the spec's test agent key for this chain and contract;
- sends each step and compares its `wasm-*` events with `expect_events`; a step with
  `expect_error` is only simulated, and passes only if the contract itself refuses it;
- at the end, compares the passport, every payee's balance change (gas added back) and the
  contract's balance with `expect_final`. The owner's balance is checked once for the whole run.
  ME Hub itself also pays the owner a little MEC inside some transactions (a transfer with no
  sender, about 0.007 MEC over a run at SCALE=10). That isn't the contract's doing, so the check
  leaves it out and prints it on its own line.

Steps after `advance_seconds: 601` wait for real time to pass the grace period, so a run takes
about 25 minutes: one 10-minute wait inside the scenarios and one for the cleanup, which revokes
and withdraws every passport and sends the payees' MEC back to the owner.

At full size the run locks about 26 MEC at once, plus gas. With less MEC, divide every amount by
10 or 100 (the checks still hold). Start after 00:00 UTC and not within 90 minutes of the next
midnight UTC (11:30 PM Lagos time), because the daily caps count per UTC day and a run at
SCALE=10 has taken 58 minutes.

The scenarios make their own fresh contracts from the code id in `deployment.json`, so they need
no deploy. To get a new build on chain, upgrade the deployed contract with `npm run migrate`
(below). Don't run `npm run deploy` again: it makes a new contract at a new address and
overwrites `deployment.json`, and Lane B uses the current address. `deploy` refuses while
`deployment.json` exists unless `FORCE_DEPLOY=1` is set.

```powershell
cd scripts\passport
git pull
npm ci
npm run build      # prints the wasm's sha256
npm run selftest   # IOU signing matches the spec vectors; no chain, no wallet
npm run scenarios  # or: $env:SCALE="10"; npm run scenarios
```

To rerun some scenarios only: `$env:ONLY="happy_path,equivocation_report"; npm run scenarios`.
Exit code 0 is a pass, 1 a fail. Clear the variables afterwards with
`Remove-Item Env:SCALE, Env:ONLY`.

The spec file is read from the repo's `spec\scenarios.json`, or from `origin/spec` when this
branch doesn't have it; `ARRHESSA_SCENARIOS` points at another copy.

### Dropped connections and getting MEC back

If the link to the testnet node drops, the script waits and tries again (up to 12 times, waiting
up to 30 seconds between tries) and prints `connection problem ...; trying again`. A transaction
is signed once and resent by its hash, so a retry never pays twice. The run record is saved after
every step, so a run that stops still leaves `runs\scenarios-<time>.json` with
`"result": "STOPPED"` and the hashes it got.

When a run stops early, its passports still hold MEC. To get it back:

```powershell
npm run cleanup
```

`cleanup` finds every scenario contract of the code id in `deployment.json` and of the code ids
it was upgraded from (`previousCodeIds`). It leaves the deployed contract itself alone, because
its passports are real ones. It revokes each passport of yours that still holds MEC, not only
passport 1, withdraws once the 10-minute grace period is over (so it can take
10 to 15 minutes), and sends what is left in the payee addresses (#10 onwards) back to the
owner. It saves `runs\cleanup-<time>.json` and prints the owner's balance before and after. It is
safe to run again: a second run finds nothing to do.

## Upgrade in place (0.2.2)

Version 0.2.0 added two events to the contract, `wasm-passport_created` on create_passport and
`wasm-revoked` on revoke, as spec/contract-api.json describes them. The `wasm` attributes stay as
they were. Version 0.2.1 fixes what a code review found: a report of an equivocation no longer
pays from the bond after the revoke grace period, and one that pays nothing no longer marks the
payee's IOUs as settled, so a forged report can't stop honest IOUs from settling. `migrate` also
refuses to go back to an older version, and `instantiate` refuses an empty denom. Version 0.2.2
stops counting strikes once a DID is frozen, so the count stays at 3; the violation is still
refused and still closes the IOU.
`npm run migrate` swaps the code of the contract in `deployment.json` for the new
build: the address, the passports and the MEC they hold stay the same. Only the wallet that
deployed it can do this, because it is the contract's admin.

```powershell
cd scripts\passport
git pull
npm ci
npm run build      # prints the new wasm's sha256
npm run migrate    # stores the new code, migrates the contract, updates deployment.json
npm run scenarios  # or: $env:SCALE="10"; npm run scenarios
```

`migrate` prints the code id and version before and after, and stops without spending anything
if this wallet isn't the admin or the build is the one already deployed. `deployment.json`
keeps the same contract address, with the new `codeId`, the `migrateTx`, and the old code ids
and store transactions in `previousCodeIds` and `previousStoreTxs`. The scenarios run then makes fresh contracts from the new code id and checks
the two new events too, so it needs the spec version that expects them.

In expected events the spec writes `withdraw_after` as `$block_time+600`: the runner fills in the
revoke's block time plus 600. It also uses your ME ID's real KYC level where the spec writes
`config.owner_kyc_level`.

## Build notes

Same rules as Gate 0: Rust 1.81 and `wasm-opt -Oz --signext-lowering`, because ME Hub's wasmd 0.43
refuses newer wasm features. Local tests:

```powershell
cd contracts\arrhessa-passport
cargo +1.81.0 test --locked --no-fail-fast
```

`tests/scenarios.rs` and `arrhessa-iou`'s `tests/vectors.rs` read `spec/scenarios.json` and
`spec/vectors.json`. Until `spec` is merged into `lane-a` they fail with a message saying so;
`--no-fail-fast` still runs every other test file. To run them, check out the spec branch beside
this one and point the variables at it:

```powershell
git worktree add ..\arrhessa-spec origin/spec-passport-events
$env:ARRHESSA_SCENARIOS = "$PWD\..\arrhessa-spec\spec\scenarios.json"
$env:ARRHESSA_VECTORS = "$PWD\..\arrhessa-spec\spec\vectors.json"
```
