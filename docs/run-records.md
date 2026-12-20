# Run records

Everything here happened on the ME testnet (`mechain_400-1`), on the deployed contract
`me1uhezckzgw0n6yzqth4vej6rtamrq0ytw4r9ar7jnsykn6k300lmsky58y2` (code 185; the contract moved from code 145 to 185 on Dec 15 at 17:59 UTC, so records from before then ran on 145). Each hash opens on the
explorer at `https://www.explorer-testnet.me/transactions/<hash>`.

## Headline: a new user, from nothing to a slash, in under three minutes

A person who had never used the product opened `/app` in a clean browser window, created a wallet,
got a Testnet ME ID from the faucet, created a passport, ran four paid calls and then the rogue
agent. No special accounts, setup codes or routes.

| Step | Time (UTC) | Transaction |
| --- | --- | --- |
| Passport 6 created (budget 0.05 MEC, bond 0.04 MEC) | 12:39:03 | [`9E351304ED32…`](https://www.explorer-testnet.me/transactions/9E351304ED323EBFC26254B4623D43199785AD20A1F06EE24D565C378C4ED4D9) |
| Six paid calls, each served as soon as the agent signed | 12:39:20 to 12:39:34 | none until settled |
| Calls settled, 0.03 MEC paid to one API | 12:41:26 | [`1CD2C3C8F52C…`](https://www.explorer-testnet.me/transactions/1CD2C3C8F52CF0F700ABB3D4DB6244B8521BDC4E5286CF2EB3E2C8D66C66CB5C) |
| Next settlement refused, strike recorded, API paid from the bond | 12:41:30 | [`C0FC9FDAA3DE…`](https://www.explorer-testnet.me/transactions/C0FC9FDAA3DEA741944328E8E7B30FDFB9921E4D3A97738CA9DABF69571C66FB) |

**From passport creation to the slash: 2 minutes 27 seconds.** The owner is ME ID `2612152090473`.

In plain words: the agent spent past its daily limit, so the contract refused the payment, recorded
a strike against the owner's ME ID, and the other API was paid 0.03 MEC from the bond. The public page
for the passport shows all of it, signed out, on a phone-sized screen:
[verify-6-390px.png](evidence/verify-6-390px.png).

Both APIs had served the calls, because each checks only its own IOU. The refusal came when the
IOUs were settled together on chain.

## The demo agent

A real agent owned by the team's ME ID `2612153411865` makes a paid call hourly, 07:00 to 18:00 UTC, so the feed and
the landing page always show recent activity (see [demo-agent.md](demo-agent.md)). Its passport 5:

| Step | Transaction |
| --- | --- |
| Passport 5 created | [`F14B6A2E8816…`](https://www.explorer-testnet.me/transactions/F14B6A2E8816B887E5DB02C498209364119E6E1B25617B5CE412F21C27E177B8) |
| First two paid calls settled | [`BFDDF8E30FA2…`](https://www.explorer-testnet.me/transactions/BFDDF8E30FA2C6EF1DE257DAF5CCC6A29D2D32874FD8372B3178006EC69BB54E), [`7080944268B8…`](https://www.explorer-testnet.me/transactions/7080944268B88833E2824B50FBA414B4705479A3A7E955BA2B719DD4C363CEF9) |

## The nine spec scenarios

All nine scenarios of `spec/scenarios.json` pass on testnet when driven from the TypeScript client
(amounts divided by 100, one fresh contract instance per scenario). The record, with 42 scenario
transactions (plus the setup and cleanup transactions), is the Dec 17 run against code 185:
[packages/chain/runs/scenarios-2026-12-17T11-36-25-955Z.json](../packages/chain/runs/scenarios-2026-12-17T11-36-25-955Z.json).
The earlier Dec 15 run, against code 145, is kept beside it.

## A rogue run by hand

Passport 3 (a separate test run): two APIs each accepted an IOU the vault could not cover together.
One settled, the other was refused, a strike was recorded and the bond paid the API:
[settled](https://www.explorer-testnet.me/transactions/03E3F84B4286C085AD24B318253966D96525D16E0CE9048C61DD663F07DFF89B),
[refused, struck, slashed](https://www.explorer-testnet.me/transactions/1063A3FE50498E57C1C14720951648E38CAF7E300960DD649DB3D2581D862D0B).

## Deposit, revoke and withdraw

Passport 15, a throwaway on the team's ME ID, made with
[packages/chain/scripts/lifecycle.ts](../packages/chain/scripts/lifecycle.ts) on Dec 20. It paid for
no calls. The owner's balance fell by the transaction fees alone (0.00155639 MEC), so everything put
in came back. [Record](../packages/chain/runs/lifecycle-2026-12-20T16-30-17-531Z.json),
[public page](https://arrhessa.ajkadri.dev/verify/15).

| Step | Passport afterwards | Transaction |
| --- | --- | --- |
| Created (budget 0.05 MEC, bond 0.04 MEC) | active | [`452395443A13…`](https://www.explorer-testnet.me/transactions/452395443A13DD1347FE3B63BDD79E7D46CF8100D8CF8080C37A0269201F6403) |
| 0.01 MEC added to the budget | active, budget 0.06 | [`0A88E51385C2…`](https://www.explorer-testnet.me/transactions/0A88E51385C220BA1C3D43C9E2F9DE8DD8DB92D95115DDD6C18957C200FAD2A5) |
| Revoked | revoked, withdraw opens 10 minutes later | [`9415E738DAA1…`](https://www.explorer-testnet.me/transactions/9415E738DAA160D89916D3A1AA1797DC322DE758D1E4361BACF955EA2836FBCA) |
| Withdrawn: 0.06 budget and 0.04 bond returned | revoked, budget 0, bond 0 (shown as withdrawn) | [`FDF1BABD3EE9…`](https://www.explorer-testnet.me/transactions/FDF1BABD3EE92515A118CC26603CF19F8B69D3C79483D2824B95BBD5F260778A) |
