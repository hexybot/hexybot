import assert from "node:assert/strict";
import test from "node:test";
import { skippedBeforeFailure } from "../src/follow.ts";

test("only a newer failed gate disambiguates a skipped draft on the same workflow and PR", () => {
  const gate = { name: "Gate", app: 15368 };
  const check = (id: number, conclusion: string) => ({
    name: gate.name,
    app: { id: gate.app },
    head_sha: "head",
    status: "completed",
    conclusion,
    check_suite: { id },
  });
  const skipped = check(2, "skipped"),
    failed = check(3, "failure");
  const run = (id: number, conclusion: string) => ({
    id,
    workflow_id: 5,
    head_sha: "head",
    head_branch: "topic",
    repository: { id: 11 },
    head_repository: { id: 11 },
    pull_requests: [{ number: 42 }],
    event: "pull_request",
    status: "completed",
    run_number: id,
    check_suite_id: id,
    conclusion,
  });
  const before = run(2, "skipped"),
    after = run(3, "failure");
  const select = (
    patch = {},
    checks = [failed, skipped],
    runs = [{ ...after, ...patch }, before],
  ) =>
    skippedBeforeFailure(
      checks,
      gate,
      { sha: "head", repoId: 11, branch: "topic", pr: 42, workflow: 5 },
      () => Promise.resolve({ total_count: runs.length, workflow_runs: runs }),
    );
  return (async () => {
    assert.equal(await select(), skipped);
    for (const patch of [
      { run_number: 1 },
      { pull_requests: [{ number: 43 }] },
      { head_repository: { id: 7 } },
      { workflow_id: 6 },
      { conclusion: "success" },
      { status: "in_progress" },
      { head_sha: "other" },
      { check_suite_id: 4 },
    ])
      assert.equal(await select(patch), undefined);
    assert.equal(await select({}, [failed, failed, skipped]), undefined);
    assert.equal(
      await select({}, [failed, skipped], [before, after, run(4, "success")]),
      undefined,
    );
  })();
});
