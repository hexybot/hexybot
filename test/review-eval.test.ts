import assert from "node:assert/strict";
import { test } from "node:test";
import { cases, score } from "../scripts/review-cases.ts";

test("evaluation counts known causes once, separates noise, rejects incomplete grading", () => {
  const rows = cases.map((c) => ({
    id: c.id,
    findings: [...c.causes],
    grades: c.causes.map((_, i) => i),
    ms: 5,
    costMicros: 2,
  }));
  assert.ok(rows[0] && rows[1]);
  rows[0].grades.push(0);
  rows[0].findings.push("repeat");
  rows[1].grades.push(-1);
  rows[1].findings.push("noise");
  const stats = score(rows);
  assert.equal(stats.duplicates, 1);
  assert.equal(stats.cleanNoise, 1);
  assert.equal(stats.costMicros, 2 * cases.length);
  assert.equal(stats.recall, 1);
  assert.throws(() => score(rows.slice(1)));
  assert.throws(() => score([...rows, rows[0]]));
  rows[0].grades = [99, 0];
  assert.throws(() => score(rows));
});

import { review } from "../src/review.ts";
import { reconcile, verifyCandidates } from "../src/verification.ts";

test("the same field mismatch survives only when the adapter passes it through", async () => {
  const adapters = cases.filter((c) => c.id.startsWith("adapter-"));
  assert.equal(adapters.length, 3);
  for (const c of adapters) {
    const candidates = await review(c.input, async () =>
      JSON.stringify({
        findings: [
          {
            path: "display.js",
            line: 1,
            severity: "medium",
            title: "Restore cents",
            evidence: "The display divides a missing field by 100",
            suggestion: "Map minor to cents",
          },
        ],
      }),
    );
    const decisions = await verifyCandidates(c.input, [candidates], async (_system, data) => {
      const { files } = JSON.parse(data);
      assert.deepEqual(files, c.input.files);
      const adapter = files.find((file: { path: string }) => file.path === "adapter.js");
      const verdict = !adapter
        ? "insufficient"
        : adapter.patch.includes("v.minor")
          ? "contradicted"
          : "supported";
      return JSON.stringify({ decisions: [{ id: 0, verdict, refs: !adapter ? [] : [1, 2] }] });
    });
    const result = reconcile(c.input, [candidates], decisions);
    assert.equal(result.kept.flat().length, c.causes.length);
    if (c.unknown) assert.match(result.summary, /1 insufficient/);
  }
});
