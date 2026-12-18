import assert from "node:assert/strict";
import { test } from "node:test";
import { estimateMinutes } from "../scripts/minutes.ts";

test("rounds each billable job separately", () => {
  assert.equal(estimateMinutes([8, 41, 6]), 3);
  assert.equal(estimateMinutes([55]), 1);
});
test("accounts for skipped jobs and exact minute boundaries", () => {
  assert.equal(estimateMinutes([0, 60, 60.01]), 3);
});
test("rejects missing, negative or nonfinite times", () => {
  for (const jobs of [[], [-1], [Number.NaN], [Number.POSITIVE_INFINITY]]) {
    assert.throws(() => estimateMinutes(jobs), RangeError);
  }
});
test("charges zero minutes when every job is skipped", () => {
  assert.equal(estimateMinutes([0, 0, 0]), 0);
});
