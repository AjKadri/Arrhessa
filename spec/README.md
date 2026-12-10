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
