import assert from "node:assert/strict";
import { test } from "node:test";
import { approveReview, release } from "../src/governance.ts";

const sha = "d".repeat(40);
const base = "a".repeat(40);
const repo = "owner/repo";
function fixture() {
  const state = {
    draft: false,
    mergeable: true as boolean | null,
    reads: 0,
    loseMergeability: false,
    path: "docs/test.md",
    author: 29,
    head: sha,
    base,
    green: true,
    existing: false,
    claims: 0,
    writes: [] as string[],
  };
  const request: typeof fetch = async (url, init) => {
    const path = new URL(String(url)).pathname.split(repo)[1];
    const json = (x: unknown, status = 200) => Response.json(x, { status });
    if (init?.method === "POST") {
      state.writes.push(String(path));
      if (path === "/git/refs") return json({}, ++state.claims > 1 ? 422 : 201);
      if (path === "/pulls/5/reviews") {
        assert.match(JSON.parse(String(init.body)).body, /Approved under the documentation policy/);
        return json({ state: "APPROVED", commit_id: sha }, 200);
      }
      if (path === "/actions/workflows/99/dispatches") return new Response(null, { status: 204 });
      return assert.fail("unexpected write");
    }
    switch (path) {
      case "":
        return json({ id: 7, full_name: repo, default_branch: "main" });
      case "/git/ref/heads/main":
        return json({ ref: "refs/heads/main", object: { type: "commit", sha: state.base } });
      case "/pulls/5":
        return json({
          number: 5,
          state: "open",
          draft: state.draft,
          mergeable: ++state.reads === 4 && state.loseMergeability ? null : state.mergeable,
          user: { id: state.author, type: "User" },
          head: { sha: state.head, repo: { id: 7 } },
          base: { repo: { id: 7 }, sha: state.base, ref: "main" },
          changed_files: 1,
        });
      case "/pulls/5/files":
        return json([{ filename: state.path, status: "modified" }]);
      case "/pulls/5/comments":
        return json([]);
      case "/pulls/5/reviews":
        return json([
          { user: { type: "User", id: 11 }, state: "APPROVED", commit_id: sha },
          ...(state.existing
            ? [{ user: { id: 44, type: "Bot" }, commit_id: sha, state: "APPROVED" }]
            : []),
        ]);
      case `/commits/${sha}/check-runs`:
        return json({
          total_count: 1,
          check_runs: [
            {
              name: "Checks",
              head_sha: sha,
              status: "completed",
              conclusion: state.green ? "success" : "failure",
              app: { id: 12 },
            },
          ],
        });
      case "/actions/workflows/99":
        return json({ id: 99, path: ".github/workflows/publish.yml", state: "active" });
      default:
        return assert.fail(String(path));
    }
  };
  const common = {
    repo,
    id: 7,
    sha,
    request,
    token: "read",
    write: async () => "write",
    checks: [{ name: "Checks", app: 12 }],
    enabled: true,
  };
  return {
    state,
    approve: () =>
      approveReview({
        ...common,
        pr: 5,
        owners: [11],
        approvals: 1,
        reviewers: [],
        bot: 44,
        paths: ["docs/test.md"],
      }),
    dispatch: () => release({ ...common, workflow: 99, path: ".github/workflows/publish.yml" }),
  };
}
test("explicit green documentation review and existing approval", async () => {
  const f = fixture();
  assert.equal(await f.approve(), "approved");
  f.state.existing = true;
  assert.equal(await f.approve(), "existing");
  assert.equal(f.state.writes.length, 1);
});
test("reject stale, self-authored, unapproved and unsafe PRs", async () => {
  for (const change of [
    { head: base },
    { draft: true },
    { mergeable: null },
    { loseMergeability: true },
    { green: false },
    { author: 11 },
    { author: 44 },
    { path: ".github/workflows/a.yml" },
  ]) {
    const f = fixture();
    Object.assign(f.state, change);
    await assert.rejects(f.approve());
    assert.equal(f.state.writes.length, 0);
  }
});
test("deployment dispatch requires the green tip and claims it once", async () => {
  const f = fixture();
  await assert.rejects(f.dispatch());
  f.state.base = sha;
  assert.equal(await f.dispatch(), "dispatched");
  await assert.rejects(f.dispatch());
  assert.equal(f.state.writes.filter((w) => w.endsWith("dispatches")).length, 1);
});

test("release evidence binds run, attempt, repository, workflow, target and reservation without writes", async () => {
  const { releaseEvidence } = await import("../src/governance.ts");
  const config = { repo, id: 7, sha, workflow: 99, path: ".github/workflows/publish.yml", run: 57 };
  const row = {
    id: 57,
    repository: { id: 7 },
    workflow_id: 99,
    path: config.path,
    head_sha: sha,
    head_branch: "main",
    event: "workflow_dispatch",
    run_attempt: 1,
    status: "completed",
    conclusion: "success",
  };
  for (const change of [
    {},
    { head_sha: base },
    { run_attempt: 2 },
    { workflow_id: 88 },
    { event: "push" },
    { repository: { id: 8 } },
  ]) {
    const run = () =>
      releaseEvidence(config, "read", async (url, init) => {
        assert.equal(init?.method, "GET");
        const path = new URL(String(url)).pathname;
        if (path.endsWith("/runs/57")) return Response.json({ ...row, ...change });
        if (path.includes("/git/ref/"))
          return Response.json({
            ref: `refs/heads/hexybot/release-99-${sha}`,
            object: { type: "commit", sha },
          });
        return Response.json({ id: 7, full_name: repo, default_branch: "main" });
      });
    if (Object.keys(change).length) await assert.rejects(run());
    else assert.equal(await run(), "success");
  }
});

test("health evidence requires a unique successful job and executed revision probe in the reserved run", async () => {
  const { releaseEvidence } = await import("../src/governance.ts");
  const config = {
    repo,
    id: 7,
    sha,
    workflow: 99,
    path: ".github/workflows/publish.yml",
    run: 57,
    health: { job: "health", step: "Verify served revision" },
  };
  const step = { name: config.health.step, status: "completed", conclusion: "success" };
  const job = {
    name: "health",
    run_id: 57,
    run_attempt: 1,
    head_sha: sha,
    status: "completed",
    conclusion: "success",
    steps: [step],
  };
  const verify = (jobs: unknown[], total = jobs.length) =>
    releaseEvidence(config, "read", async (url) => {
      const path = new URL(String(url)).pathname;
      if (path.endsWith("/attempts/1/jobs")) return Response.json({ jobs, total_count: total });
      if (path.endsWith("/runs/57"))
        return Response.json({
          id: 57,
          repository: { id: 7 },
          workflow_id: 99,
          path: config.path,
          head_sha: sha,
          head_branch: "main",
          event: "workflow_dispatch",
          run_attempt: 1,
          status: "completed",
          conclusion: "success",
        });
      if (path.includes("/git/ref/"))
        return Response.json({
          ref: `refs/heads/hexybot/release-99-${sha}`,
          object: { type: "commit", sha },
        });
      return Response.json({ id: 7, full_name: repo, default_branch: "main" });
    });
  for (const rows of [
    [],
    [job, job],
    [{ ...job, head_sha: base }],
    [{ ...job, run_id: 58 }],
    [{ ...job, run_attempt: 2 }],
    [{ ...job, steps: [] }],
    [{ ...job, steps: [step, step] }],
    [{ ...job, steps: [{ ...step, conclusion: "skipped" }] }],
    [{ ...job, conclusion: "failure" }],
  ])
    await assert.rejects(verify(rows));
  await assert.rejects(verify([job], 2));
  assert.equal(await verify([job]), "success");
});
