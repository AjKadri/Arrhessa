import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { SpendCapReached, spendGuard } from "../src/index.ts";

const file = () => join(mkdtempSync(join(tmpdir(), "arrhessa-")), "spend.json");

it("a call that straddles midnight does not raise the next day's cap", () => {
  let now = Date.parse("2026-12-20T23:59:59Z");
  const guard = spendGuard(file(), 100, () => now);
  const settle = guard.reserve(90);
  now = Date.parse("2026-12-21T00:00:01Z");
  settle(10);
  expect(guard.spent()).toBeGreaterThanOrEqual(0);
  expect(() => guard.reserve(101)).toThrow(SpendCapReached);
});

it("refuses a cap that is not a number instead of spending without one", () => {
  expect(() => spendGuard(file(), Number("1 USD"))).toThrow(/cap/);
});
