import assert from "node:assert/strict";
import test from "node:test";
import type { Snapshot } from "../src/core.ts";
import { renderComment, validateFindings } from "../src/findings.ts";

const snapshot: Snapshot = {
  files: [{ path: "src/example.ts", patch: "@@ -1 +1 @@", lines: [4, 5] }],
  skipped: [{ path: "private.txt", reason: "excluded" }],
  digest: "abc123",
  bytes: 12,
};
const finding = {
  path: "src/example.ts",
  line: 4,
  severity: "high" as const,
  title: "Null dereference",
  evidence: "Value may be null here.",
  suggestion: "Check it first.",
};

test("validates findings against changed lines", () => {
  assert.deepEqual(validateFindings({ findings: [finding] }, snapshot), [finding]);
  for (const bad of [
    null,
    {},
    { findings: [finding, finding] },
    { findings: [{ ...finding, line: 3 }] },
    { findings: Array(11).fill(finding) },
    { findings: [{ ...finding, title: `ghp_${"0".repeat(24)}` }] },
  ]) {
    assert.throws(() => validateFindings(bad, snapshot));
  }
});

test("renders advisory output with incomplete coverage and no skipped paths", () => {
  const comment = renderComment(snapshot, []);
  assert.match(comment, /incomplete/i);
  assert.doesNotMatch(comment, /private\.txt/);
  assert.match(renderComment(snapshot, [finding]), /Null dereference/);
});

test("renderer neutralizes markdown and HTML injection", () => {
  const comment = renderComment(snapshot, [
    {
      ...finding,
      title: "<img src=x> @everyone [click](https://evil.test)",
      evidence: "```\n# hi",
      suggestion: "<script>x</script>",
    },
  ]);
  assert.doesNotMatch(comment, /<img|<script|@everyone|\]\(https:/);
});
