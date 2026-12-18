import assert from "node:assert/strict";
import { test } from "node:test";
import { policy } from "../src/automation/policy.ts";

const config = {
  repo: "org/repo",
  repoId: 7,
  installation: 3,
  owners: [14],
  mode: "approval",
  maxCalls: 3,
  enabled: true,
  paths: ["src/main.ts"],
  image: `test@sha256:${"1".repeat(64)}`,
  check: ["test"],
  contextPaths: ["docs/"],
};
test("approved paths select suites and reusable task guidance without expanding access", () => {
  const profile = {
    paths: ["src/"],
    checks: [["lint"]],
    guidance: "Check backwards compatibility",
    documents: ["docs/style.md"],
  };
  const p = policy({
    ...config,
    workflows: [profile, { ...profile, paths: ["web/"], checks: [["browser"]] }],
  });
  assert.deepEqual(p.workflow?.checks, [["lint"]]);
  assert.deepEqual(p.workflow?.documents, ["docs/style.md"]);
  for (const change of [
    { documents: ["other.md"] },
    { paths: ["../"] },
    { checks: [[]] },
    { guidance: "https://bad.test" },
  ])
    assert.throws(() => policy({ ...config, workflows: [{ ...profile, ...change }] }));
});
