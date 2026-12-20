# spec/

The seam between the two lanes, owned by both.

## Changing it

1. Make the change on a branch named `spec`.
2. Get approval from both people.
3. Merge it into both lane branches, so their copies never drift.

## Files

These will live here:

- `iou.md`
- `contract-api.json`
- `vectors.json`
- `scenarios.json`

The code and the mock must both pass `vectors.json` and `scenarios.json`. If the code disagrees with `spec/`, the code is wrong.

## Known limits

Both lanes agreed to keep these as they are for the demo. The live contract (0.2.3) behaves this way.

1. **Reporter reward:** whoever reports an equivocation gets 10% of the bond, at most once per
   passport. The holder of a stolen agent key can collect it once by reporting its own
   equivocation. Later: pay the cheated payee instead.
2. **Cap and allowance changes take effect at once:** an owner who lowers a cap or removes a payee
   before it settles takes a strike, and the payee's loss is capped at its allowance. Later: honour
   IOUs signed before the change.
3. **Freeze covers the whole ME ID:** the third strike freezes every passport on the owner's DID,
   not only the one that misbehaved. This stays: it is the core claim.
4. **Daily cap counts by the day of settlement:** an IOU signed before midnight UTC and settled
   after it counts against the new day. The settler runs every 30 seconds, so this only matters
   near midnight UTC. Later: settle IOUs from before midnight first.
5. **`passport_by_did` has no paging:** it returns every passport on the DID. Later: add
   `start_after` and `limit`.
