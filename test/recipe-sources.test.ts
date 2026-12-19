import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { gate, readGithub } from "../src/recipes/github.ts";
import { configure, report } from "../src/recipes/index.ts";
import { localChanges } from "../src/recipes/local.ts";

const repo = { id: 7, full_name: "org/demo", default_branch: "main" };
const scope = { repo: "org/demo", repoId: 7 };
const sha = "a".repeat(40);
const pr = {
  number: 4,
  state: "open",
  title: "Fix",
  head: { sha },
  draft: false,
  commits: 1,
  base: { repo },
};
function fake(rows: unknown[], paths: string[] = []): typeof fetch {
  return async (url, init) => {
    assert.equal(init?.method, "GET");
    assert.equal(init.redirect, "error");
    assert.ok(String(url).startsWith("https://api.github.com/repos/org/demo"));
    paths.push(String(url).split("/org/demo")[1] ?? "");
    assert.ok(rows.length);
    return Response.json(rows.shift());
  };
}
test("live reports pin repository identity, select only requested sources, bound reads and propagate partial results", async () => {
  const cfg = configure({ ...scope, recipes: ["ci"] });
  const paths: string[] = [];
  const jobs = [{ run_id: 12, head_sha: sha, name: "unit", conclusion: "failure", steps: [] }];
  const runs = {
    workflow_runs: [{ id: 12, head_sha: sha, conclusion: "failure", run_attempt: 2 }],
  };
  const src = await readGithub(cfg, "token", fake([repo, runs, { jobs, total_count: 1 }], paths));
  assert.equal(report(cfg, src).sections[0]?.incomplete, false);
  assert.equal(paths.length, 3);
  assert.match(paths[2] ?? "", /runs\/12\/attempts\/2\/jobs/);
  await assert.rejects(readGithub(cfg, "token", fake([{ ...repo, id: 9 }])));
  const small = await readGithub({ ...cfg, maxReads: 2 }, "token", fake([repo, runs]));
  assert.ok(report(cfg, small).sections[0]?.incomplete);
  const stale = await readGithub(
    cfg,
    "token",
    fake([repo, runs, { jobs: [{ ...jobs[0], head_sha: "b".repeat(40) }], total_count: 1 }]),
  );
  assert.ok(report(cfg, stale).sections[0]?.incomplete);
});
test("WIP gate requires a complete stable read and refuses a changed revision", async () => {
  const cfg = configure({ ...scope, recipes: ["wip"] });
  const commits = [{ sha, commit: { message: "Fix" } }];
  const check = (rows: unknown[]) => gate(cfg, 4, sha, "token", fake(rows));
  assert.equal(await check([pr, commits, pr]), true);
  assert.equal(await check([pr, [{ sha, commit: { message: "[WIP] test" } }], pr]), false);
  assert.equal(await check([{ ...pr, draft: true }]), false);
  await assert.rejects(check([pr, [], pr]));
  await assert.rejects(check([pr, commits, { ...pr, title: "edited" }]));
  await assert.rejects(check([pr, commits, { ...pr, head: { sha: "b".repeat(40) } }]));
  await assert.rejects(check([pr, commits, { ...pr, base: { repo: { ...repo, id: 5 } } }]));
});
test("read committed changes and docs at pinned revisions without using working tree content", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "recipe-"));
  t.after(() => rmSync(dir, { force: true, recursive: true }));
  const git = (...args: string[]) =>
    execFileSync("git", ["-C", dir, ...args], { encoding: "utf8" }).trim();
  git("init", "-q");
  git("config", "user.email", "bot@example.test");
  git("config", "user.name", "Bot");
  writeFileSync(join(dir, "README.md"), "Use oldMethod\n");
  writeFileSync(join(dir, "api.ts"), "export function oldMethod() {}\n");
  git("add", ".");
  git("commit", "-qm", "base");
  const base = git("rev-parse", "HEAD");
  writeFileSync(join(dir, "api.ts"), "export function newMethod() {}\n");
  git("commit", "-qam", "rename");
  const head = git("rev-parse", "HEAD");
  writeFileSync(join(dir, "README.md"), "local change");
  const data = localChanges(dir, base, head);
  const result = report(configure({ ...scope, recipes: ["review", "docs"] }), {
    ...data,
    repoId: 7,
  });
  assert.deepEqual(
    result.sections.map((s) => s.items.length),
    [1, 1],
  );
  assert.throws(() => localChanges(dir, "--help", head));
});

test("an unmatched failed run is partial even without failed job rows", async () => {
  const cfg = configure({ ...scope, recipes: ["ci"] });
  const runs = {
    workflow_runs: [{ id: 12, head_sha: sha, conclusion: "failure", run_attempt: 1 }],
  };
  const jobs = [{ run_id: 12, head_sha: sha, name: "unit", conclusion: "success", steps: [] }];
  const data = await readGithub(cfg, "token", fake([repo, runs, { jobs, total_count: 1 }]));
  assert.ok(report(cfg, data).sections[0]?.incomplete);
});
test("pagination and budgets never turn a hidden open PR into a branch candidate", async () => {
  const cfg = configure({ ...scope, recipes: ["branches"], maxReads: 4 });
  const closed = {
    ...pr,
    state: "closed",
    merged_at: new Date().toISOString(),
    head: { sha, ref: "topic", repo },
  };
  const pages = [
    repo,
    [],
    [{ ...pr, head: { ...pr.head, ref: "feature" }, base: { repo, ref: "topic" } }],
    [closed],
  ];
  const request: typeof fetch = async () => {
    const value = pages.shift();
    return Response.json(value, {
      headers: pages.length === 2 ? { link: '<https://other.test/>; rel="next"' } : {},
    });
  };
  const data = await readGithub(cfg, "token", request);
  const section = report(cfg, data).sections[0];
  assert.ok(section?.incomplete);
  assert.deepEqual(section.items, []);
});
