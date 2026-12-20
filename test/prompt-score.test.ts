import assert from "node:assert/strict";
import { test } from "node:test";
import { diagnoses } from "../scripts/prompt-score.ts";

test("a matching line needs the seeded cause and consequence", () => {
  const match = (id: string, evidence: string, line = 2) =>
    diagnoses(id, { line, evidence, path: "src/pricing.ts" });
  assert.ok(!match("numeric-order", "Sorting mutates the array."));
  assert.ok(!match("numeric-order", "The new sort is lexical."));
  assert.ok(match("numeric-order", "String ordering puts 10 before 2."));
  assert.ok(match("zero-discount", "A valid zero now falls back to 10."));
  assert.ok(!match("zero-discount", "A valid zero now falls back to 10.", 3));
  assert.ok(!match("zero-preserved", "A valid zero now falls back to 10."));
  assert.ok(!match("zero-discount", "Null defaults to 10."));
  assert.ok(!match("zero-discount", "Null defaults to 10 while zero is preserved."));
  assert.ok(!match("numeric-order", "String values 10 and 2 cause mutation."));
});
