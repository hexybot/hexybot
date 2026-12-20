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

import { readFileSync } from "node:fs";
import { parse } from "yaml";

test("hosted approvals retain the exact GitHub queue policy scoped by repository and issue", () => {
  for (const file of [".github/workflows/hosted-draft.yml", "examples/hosted-draft.yml"]) {
    const workflow = parse(readFileSync(file, "utf8"));
    const source = file.startsWith("examples/")
      ? `\${{ inputs.source != 'github' && inputs.source && format('{0}-', inputs.source) || '' }}`
      : "";
    assert.deepEqual(workflow.concurrency, {
      group: `hexybot-draft-\${{ github.repository_id }}-${source}\${{ inputs.issue }}`,
      queue: "max",
    });
  }
});

test("repair, approval and dispatch share an issue queue while automatic repairs also serialize across the repository", () => {
  for (const dir of [".github/workflows", "examples"]) {
    const workflow = parse(readFileSync(dir + "/issue-intake.yml", "utf8"));
    assert.deepEqual(workflow.concurrency, {
      group:
        "${{ github.event_name == 'issues' && github.event.action == 'opened' && format('hexybot-draft-{0}-{1}', github.repository_id, github.event.issue.number) || format('hexybot-intake-run-{0}', github.run_id) }}",
      queue: "max",
    });
    assert.deepEqual(workflow.jobs.draft.concurrency, {
      group:
        "hexybot-draft-${{ github.repository_id }}-${{ github.event_name == 'issues' && 'repair' || github.event.issue.number }}",
      queue: "max",
    });
  }
});
