import assert from "node:assert/strict";
import { test } from "node:test";
import { checkScan, codeFix, fixLine } from "../src/automation/code-fix.ts";

const data = {
  alert: 5,
  base: "a".repeat(40),
  tool: "Example",
  rule: "safe-mode",
  path: "src/main.ts",
  line: 2,
  from: "const safe = false;",
  to: "const safe = true;",
};
test("private scanner fixes bind rule, revision and exact line", () => {
  const fix = codeFix(data);
  const instance = {
    state: "open",
    commit_sha: data.base,
    ref: "refs/heads/main",
    location: { path: data.path, start_line: 2 },
  };
  const alert = {
    number: 5,
    state: "open",
    tool: { name: data.tool },
    rule: { id: data.rule },
    most_recent_instance: instance,
  };
  checkScan(fix, alert, "main");
  for (const change of [
    { state: "closed" },
    { number: 4 },
    { rule: { id: "other" } },
    { most_recent_instance: { ...instance, commit_sha: "b".repeat(40) } },
  ])
    assert.throws(() => checkScan(fix, { ...alert, ...change }, "main"));
  assert.equal(fixLine(fix, `start\n${data.from}\n`), `start\n${data.to}\n`);
  assert.throws(() => fixLine(fix, "start\nother\n"));
  assert.throws(() => codeFix({ ...data, path: ".github/workflows/deploy.yml" }));
});
