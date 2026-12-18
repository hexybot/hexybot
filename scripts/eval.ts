import assert from "node:assert/strict";
import { analyze } from "../src/quality/index.ts";

const regressions = [
  ["if (count = 0) reset();", "assignment-in-condition"],
  ["if (flags.ready = false) stop();", "assignment-in-condition"],
  ["if (current = null) clear();", "assignment-in-condition"],
  ["const numbers = [2, 10].sort();", "numeric-sort"],
  ["return [-2, 20, 3].sort();", "numeric-sort"],
  ["await jobs.forEach(async (job) => process(job));", "unawaited-array-foreach"],
  ["await queue.pending.forEach(async job => save(job));", "unawaited-array-foreach"],
  ["if (items === []) reset();", "empty-object-comparison"],
  ["return state.config === {};", "empty-object-comparison"],
  ["return values === [];", "empty-object-comparison"],
] as const;
const clean = [
  "if (count === 0) reset();",
  "const numbers = [2, 10].sort((a, b) => a - b);",
  "await Promise.all(jobs.map(async (job) => process(job)));",
  "return items.length === 0;",
  "return JSON.stringify(state.config) === '{}';",
];

const review = (text: string) =>
  analyze([{ path: "fixture.ts", patch: `@@ -0,0 +1 @@\n+${text}` }]);

const start = performance.now();
let detected = 0;
let unexpected = 0;
for (const [text, rule] of regressions) {
  const { findings } = await review(text);
  detected += Number(findings.some((finding) => finding.rule === rule));
  unexpected += findings.filter((finding) => finding.rule !== rule).length;
}
for (const text of clean) {
  unexpected += (await review(text)).findings.length;
}
const elapsedMs = performance.now() - start;
console.log(
  JSON.stringify(
    {
      seeded: regressions.length,
      detected,
      clean: clean.length,
      unexpected,
      elapsedMs,
      millisecondsPerDetection: detected ? elapsedMs / detected : null,
      providerCalls: 0,
      providerCost: 0,
    },
    null,
    2,
  ),
);
assert.equal(detected, regressions.length);
assert.equal(unexpected, 0);
