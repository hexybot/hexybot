import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import type { InboxRepair } from "../src/inbox-repair.ts";
import { syncPulls } from "../src/pr-inbox.ts";

for (const ci of [false, true])
  test(`draft repair from ${ci ? "CI" : "review"} checks source authority and fences uncertain writes`, async (t) => {
    const db = new DatabaseSync(":memory:");
    t.after(() => db.close());
    const sha = "a".repeat(40),
      ref = `hexybot/draft-${"b".repeat(32)}`;
    const scope = { repo: "org/example", repoId: 7, installation: 9, owners: [11] };
    const monitor = {
      ...scope,
      origin: "https://inbox.test",
      branch: "main",
      author: 15,
      reviewers: [23],
      approvals: 1,
      checks: [
        { app: 15368, name: "Lint" },
        { app: 15368, name: "CI" },
      ],
    };
    const pull = {
      number: 5,
      commits: 1,
      state: "open",
      draft: true,
      mergeable: true,
      user: { id: 15, type: "Bot" },
      head: { ref, sha, repo: { id: 7 } },
      base: { ref: "main", repo: { id: 7 } },
    };
    let suite = 44,
      allowed = false,
      executions = 0,
      checks = 0;
    let priorId = 88;
    const request: typeof fetch = async (url) => {
      const u = new URL(String(url)),
        path = u.pathname;
      if (u.hostname === "inbox.test") return Response.json([]);
      if (path.endsWith("/pulls")) return Response.json([pull]);
      if (path.endsWith("/pulls/5")) return Response.json(pull);
      if (path.endsWith("/reviews"))
        return Response.json(
          ci
            ? []
            : [
                {
                  user: { type: "Bot", id: 23 },
                  state: "CHANGES_REQUESTED",
                  body: "Handle empty lists.",
                  commit_id: sha,
                },
              ],
        );
      if (path.endsWith("/comments")) return Response.json([]);
      if (path.endsWith("/check-runs"))
        return Response.json({
          total_count: 2,
          check_runs: [
            {
              app: { id: 15368 },
              head_sha: sha,
              status: "completed",
              conclusion: ci ? "failure" : "success",
              name: "Lint",
              check_suite: { id: 31 },
            },
            {
              app: { id: 15368 },
              head_sha: sha,
              status: "completed",
              conclusion: ci ? "failure" : "success",
              name: "CI",
              check_suite: { id: 44 },
            },
          ],
        });
      const run = {
        id: 88,
        check_suite_id: suite,
        workflow_id: 42,
        run_attempt: 2,
        head_sha: sha,
        head_branch: ref,
        head_repository: { id: 7 },
        event: "pull_request",
        status: "completed",
        conclusion: "failure",
      };
      if (path.endsWith("/workflows/42/runs"))
        return Response.json({
          total_count: 3,
          workflow_runs: [
            { ...run, check_suite_id: 101 },
            { ...run, id: priorId, run_attempt: 1 },
            run,
          ],
        });
      if (path.endsWith("/runs/88")) return Response.json(run);
      return Response.json({ id: 7, full_name: scope.repo, default_branch: "main" });
    };
    const repair: InboxRepair = {
      policy: {
        ...scope,
        enabled: true,
        mode: "approval",
        maxCalls: 1,
        repairBaseline: true,
        paths: ["src/a.ts"],
        check: ["node", "--test"],
        image: `node@sha256:${"a".repeat(64)}`,
      },
      workflow: 42,
      rounds: 2,
      authorize: async (target) => {
        assert.equal(target.branch, ref);
        assert.equal(target.head, sha);
        assert.ok(allowed);
        checks++;
      },
      execute: async (options) => {
        await options.authorize();
        executions++;
        assert.equal(options.parent?.update, true);
        if (ci) throw Error("sensitive failure");
        return "https://example.test/5";
      },
    };
    const poll = (hook?: InboxRepair) =>
      syncPulls(db, monitor, "d".repeat(64), "read", request, 0, hook);
    assert.equal((await poll())[0]?.step, ci ? "fix-ci" : "changes-requested");
    assert.equal((await poll(repair))[0]?.step, "unavailable");
    allowed = true;
    const other = { ...repair, policy: { ...(repair.policy as object), installation: 10 } };
    assert.equal((await poll(other))[0]?.step, "unavailable");
    if (ci) {
      suite = 99;
      await poll(repair);
      suite = 44;
      priorId = 89;
      assert.match(JSON.stringify(await poll(repair)), /ambiguous/);
      priorId = 88;
    }
    pull.commits = 3;
    await poll(repair);
    pull.commits = 1;
    assert.equal(executions, 0);
    const result = await poll(repair);
    if (ci)
      assert.deepEqual(result, [
        {
          pr: 5,
          operation: "repair",
          repair: "uncertain",
          sha,
          step: "unavailable",
          reason: "failed",
        },
      ]);
    else assert.deepEqual(result, [{ pr: 5, sha, step: "changes-requested", repair: "executed" }]);
    assert.ok(checks >= 2);
    assert.equal(executions, 1);
    assert.match(JSON.stringify(await poll(repair)), /held/);
    assert.equal(executions, 1);
  });
