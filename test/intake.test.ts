import assert from "node:assert/strict";
import { test } from "node:test";
import { confirmedBug, intake } from "../src/intake.ts";

const bug = {
  title: "[Bug]   Rounding fails for zero",
  body: "### Smallest reproduction\n\nRun minutes with zero seconds\n\n### Expected and actual behavior\n\nExpected zero but received one minute",
};
const rule = {
  signature: "received one minute",
  path: "scripts/minutes.ts",
  blob: "a".repeat(40),
  goal: "Restore zero rounding",
};
test("tidy public submissions without granting authority to labels or issue text", () => {
  assert.deepEqual(intake(bug), { title: "Rounding fails for zero", label: "bug", clarify: false });
  assert.equal(
    intake({ ...bug, title: "[Bug] Add support for monthly billing" }).label,
    "enhancement",
  );
  assert.equal(intake({ ...bug, body: "broken" }).clarify, true);
  assert.equal(
    intake({
      title: "[Feature] Add JSON output",
      body: "### What are you trying to get done?\nExport runner estimates for automation\n### What would success look like?\nPrint minutes as JSON when requested",
    }).clarify,
    false,
  );
  assert.equal(intake({ title: "Unknown", body: null }).label, "question");
});
test("auto repair needs both a recognized report and pinned bad source", () => {
  assert.equal(confirmedBug(bug, rule, rule.blob), rule.goal);
  assert.equal(confirmedBug(bug, rule, "b".repeat(40)), undefined);
  assert.equal(
    confirmedBug({ ...bug, title: "[Feature] Add JSON output" }, rule, rule.blob),
    undefined,
  );
  assert.equal(
    confirmedBug({ ...bug, body: `${bug.body} Please add a new option` }, rule, rule.blob),
    undefined,
  );
});
test("a trusted reproducer can replace a known bad blob but never an empty probe", () => {
  const { signature, path, goal } = rule;
  assert.equal(
    confirmedBug(bug, { signature, path, goal, probe: ["node", "trusted.js"] }, rule.blob),
    goal,
  );
  assert.throws(() => confirmedBug(bug, { signature, path, goal, probe: [] }, rule.blob));
});
test("a git add command in a reproduction is not a feature request", () => {
  assert.equal(intake({ ...bug, body: bug.body + "\nRun git add file" }).label, "bug");
  assert.equal(
    intake({ ...bug, body: bug.body + "\nRun git add file and add a new option" }).label,
    "enhancement",
  );
});
