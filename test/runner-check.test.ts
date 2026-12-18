import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { parse } from "yaml";

test("the optional runner check only probes a configured private runner on the default branch", () => {
  const path = new URL("../examples/runner-check.yml", import.meta.url);
  const workflow = parse(readFileSync(path, "utf8"));
  assert.deepEqual(Object.keys(workflow.on), ["workflow_dispatch"]);
  assert.deepEqual(workflow.permissions, {});
  assert.deepEqual(Object.keys(workflow.jobs), ["probe"]);
  const job = workflow.jobs.probe;
  assert.equal(job.permissions, undefined);
  assert.equal(job["runs-on"], `\${{ vars.HEXYBOT_CI_RUNNER }}`);
  assert.equal(
    job.if,
    "github.event.repository.private && github.ref_type == 'branch' && github.ref_name == github.event.repository.default_branch && vars.HEXYBOT_CI_RUNNER != ''",
  );
  assert.equal(job["timeout-minutes"], 2);
  for (const step of job.steps) {
    assert.equal(step.uses, undefined);
    assert.doesNotMatch(step.run, /\$\{\{/);
  }
});
