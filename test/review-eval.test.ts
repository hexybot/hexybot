import assert from "node:assert/strict";
import { test } from "node:test";
import { cases, improves, score } from "../scripts/review-cases.ts";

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

test("only recommend a graded improvement with no lost causes, extra noise or higher costs", () => {
  const rows = cases.map((c) => ({
    id: c.id,
    grades: c.causes.map((_, i) => i),
    findings: [...c.causes],
    ms: 2,
    costMicros: 2,
  }));
  const baseline = structuredClone(rows);
  baseline[0]?.grades.pop();
  baseline[0]?.findings.pop();
  assert.equal(improves(baseline, rows), true);
  assert.equal(improves(rows, rows), false);
  const tradeoff = structuredClone(rows);
  tradeoff[2]?.grades.pop();
  tradeoff[2]?.findings.pop();
  assert.equal(improves(baseline, tradeoff), false);
  if (rows[1]) rows[1].costMicros++;
  assert.equal(improves(baseline, rows), false);
});

test("grading counts known false positives and prioritization errors separately", () => {
  const rows = cases.map((c) => ({
    id: c.id,
    grades: c.causes.map((_, i) => i),
    findings: [...c.causes],
    ms: 2,
    costMicros: 0,
  }));
  const trap = rows.find((row) => row.id === "guarded-caller-with-misleading-feedback");
  const ranked = rows.find((row) => row.id === "rank-user-impact");
  assert.ok(trap && ranked);
  const correct = structuredClone(rows);
  assert.equal(score(correct).rankingErrors, 0);
  trap.grades.push(-2);
  trap.findings.push("Null input throws");
  ranked.grades.reverse();
  ranked.findings.reverse();
  const scored = score(rows);
  assert.equal(scored.distractorHits, 1);
  assert.equal(scored.falsePositives, 1);
  assert.equal(scored.rankingErrors, 1);
  assert.equal(improves(rows, correct), true);
  assert.equal(improves(correct, rows), false);
});

test("verification receives only a scoped caller excerpt relevant to a candidate", async () => {
  const { snapshot } = await import("../src/core.ts");
  const { verifyCandidates } = await import("../src/verification.ts");
  const input = snapshot([{ path: "amount.ts", patch: "@@ -1 +1 @@\n-old\n+new" }]);
  const hint = {
    path: "amount.ts",
    caller: "display",
    callerPath: "display.ts",
    line: 2,
    symbol: "amount",
  };
  input.callers = [
    { ...hint, path: "unrelated.ts", excerpt: { start: 1, content: "UNRELATED" } },
    { ...hint, excerpt: { start: 1, content: "adapter(amount())" } },
  ];
  await verifyCandidates(
    input,
    [
      [
        {
          path: "amount.ts",
          line: 1,
          title: "Changed amount",
          severity: "medium",
          evidence: "Caller expects the old shape",
          suggestion: "Preserve the contract",
        },
      ],
    ],
    async (_system, data) => {
      assert.doesNotMatch(data, /UNRELATED/);
      assert.deepEqual(JSON.parse(data).caller, input.callers?.[1]);
      return '{"decisions":[{"id":0,"verdict":"contradicted","refs":[0]}]}';
    },
  );
});
