# IOU format

**Status: DRAFT.** Needs sign-off from both lanes before anything is built on it as final.

An IOU is a running, signed promise from a passport's agent key to one payee: "I owe you `cumulative_amount` in total, as of call `seq`." A newer IOU to the same payee replaces the older one.

## Signed bytes

Concatenated in this order, with no separators or padding:

| # | Field | Encoding |
|---|---|---|
| 1 | domain tag | the 15 bytes of `ARRHESSA-IOU-v1` (UTF-8, no length prefix) |
| 2 | `chain_id` | u16 big-endian byte length, then UTF-8 bytes |
| 3 | `contract` | u16 big-endian byte length, then UTF-8 bytes |
| 4 | `passport_id` | u64 big-endian |
| 5 | `payee` | u16 big-endian byte length, then UTF-8 bytes |
| 6 | `cumulative_amount` | u128 big-endian, base units (MEC has 8 decimals) |
| 7 | `seq` | u64 big-endian |

- Lengths count UTF-8 bytes, not characters.
- A string longer than 65535 bytes, a string that is not well-formed Unicode, or a number outside its range is an error. Nothing is truncated or replaced.
- Strings are signed exactly as given: no case folding, trimming or Unicode normalisation.

## Digest and signature

```
digest    = sha256(signed bytes)
signature = secp256k1 ECDSA over digest, compact r‖s (64 bytes), low-S
pubkey    = 33-byte compressed secp256k1 public key
```

The digest is the message hash itself. It is not hashed a second time. This matches CosmWasm's `secp256k1_verify(digest, signature, pubkey)`.

High-S signatures are invalid. Signers must normalise to low-S and verifiers must reject high-S.

Do not rely on the verification library for this: CosmWasm's `secp256k1_verify` (cosmwasm-crypto
1.5.8) accepts high-S signatures. The contract and the middleware must each check `s <= n/2`
before verifying.

The verifier takes `chain_id` and `contract` from its own configuration, and the signature must verify against the agent key registered on the passport.

## `seq`

> **PROPOSED: needs Lane A sign-off**

`seq` is a counter per `(passport_id, payee)`. The first call to a payee is `1` and each later call adds exactly 1. A payment with `seq` 0 is rejected, although the signature over it is well formed. This lets the contract enforce the per-call cap on cumulative IOUs:

```
new_cumulative - settled_cumulative <= (new_seq - settled_seq) * per_call_cap
```

## Equivocation

> **PROPOSED: needs Lane A sign-off**

Two IOUs with valid signatures from the passport's agent key, with the same `(passport_id, payee, seq)` and different `cumulative_amount`. Several IOUs to one payee with different `seq` are normal.

## Disallowed action

> **PROPOSED: needs Lane A sign-off**

"Disallowed" means the payee is not on the passport's allowed list. The signed bytes carry no route or action. If per-route rules are wanted, an `action` field has to be added before this format is frozen.

## HTTP 402

### Challenge

Status `402` with a JSON body:

```json
{
  "scheme": "arrhessa-iou-v1",
  "price": "1000000",
  "payee": "<payee address>",
  "passport_required": true,
  "chain_id": "mechain_400-1",
  "contract": "<contract address>",
  "next_seq_hint": "8"
}
```

`price` is in base units. `next_seq_hint` is optional. u64 and u128 values are decimal strings.

### Payment

Request header `X-IOU`: standard base64 (with padding) of this UTF-8 JSON:

```json
{
  "chain_id": "mechain_400-1",
  "contract": "<contract address>",
  "passport_id": "1",
  "payee": "<payee address>",
  "cumulative_amount": "7000000",
  "seq": "7",
  "signature": "<base64, 64 bytes>",
  "pubkey": "<base64, 33 bytes>"
}
```

All eight fields are required strings. `chain_id` and `contract` are the ones the IOU was signed for, so a server can answer `wrong_chain`. Integers are decimal digits with no sign and no leading zeros (zero is `"0"`).

### Result

- Accepted: the response carries `X-IOU-Accepted: <seq>`.
- Not charged: the payment was valid but the call was not served (the handler answered 4xx or 5xx). The response carries `X-IOU-Released: <seq>` and the server must not settle that IOU.
- Chain unreachable: `503`. A server never serves without checking the passport.
- Rejected: `402` again, with the challenge body plus a `reason`: `bad_signature`, `stale_seq`, `over_allowance`, `passport_frozen`, `revoked`, `wrong_payee`, `wrong_chain`, `unknown_key`, `over_cap` or `underpaid`.

| reason | meaning |
|---|---|
| `bad_signature` | malformed header, or the signature does not verify |
| `stale_seq` | `seq` is 0 or not above the last accepted one |
| `over_allowance` | unsettled credit would exceed this payee's allowance, or the payee has none |
| `passport_frozen` | the passport is frozen |
| `revoked` | the passport is revoked |
| `wrong_payee` | the IOU names a different payee than the challenge |
| `wrong_chain` | the IOU was made for another chain or contract |
| `unknown_key` | `pubkey` is not the passport's registered agent key |
| `over_cap` | the amount breaks the per-call or daily cap |
| `underpaid` | `cumulative_amount` rose by less than the price |
