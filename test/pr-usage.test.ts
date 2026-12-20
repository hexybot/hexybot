import assert from "node:assert/strict";
import test from "node:test";
import { usage } from "../scripts/pr-usage.ts";

test("runner estimates count overlapping jobs separately and skip unstarted jobs", () => {
  const job = {
    started_at: "2026-01-01T00:00:00Z",
    completed_at: "2026-01-01T00:00:08Z",
    conclusion: "success",
  };
  assert.deepEqual(
    usage([
      { id: 1, ...job },
      { id: 1, ...job },
      { id: 2, ...job },
      { id: 3, conclusion: "skipped" },
    ]),
    { jobs: 2, seconds: 16, minutes: 2 },
  );
  assert.throws(() => usage([{ id: 1, ...job, completed_at: null }]));
});
