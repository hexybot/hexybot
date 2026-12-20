import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { syncPulls } from "../src/pr-inbox.ts";

test("inbox retries failed reads locally and discovers missed bot drafts without trusting event text", async (t) => {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  const sha = "a".repeat(40);
  const pull = {
    number: 7,
    user: { type: "Bot", id: 5 },
    state: "open",
    draft: true,
    mergeable: true,
    head: { sha, repo: { id: 2 }, ref: `hexybot/draft-${"a".repeat(32)}` },
    base: { repo: { id: 2 }, ref: "main", sha: "b".repeat(40) },
  };
  let queued = true,
    fail = true,
    missed = false;
  let conclusion = "failure",
    paginated = false;
  let pages = 1,
    discoveryStatus = 200,
    inboxStatus = 200;
  const request: typeof fetch = async (url, init) => {
    const u = new URL(String(url));
    if (u.hostname === "inbox.test") {
      assert.equal(init?.redirect, "error");
      assert.equal(new Headers(init?.headers).get("authorization"), `Bearer ${"d".repeat(64)}`);
      if (inboxStatus !== 200) return new Response("private", { status: inboxStatus });
      if (JSON.parse(String(init?.body)).ack.length) queued = false;
      return Response.json(queued ? [{ pr: 7, hash: "f".repeat(64) }] : []);
    }
    assert.equal(u.hostname, "api.github.com");
    assert.equal(new Headers(init?.headers).get("authorization"), "Bearer read");
    if (u.pathname.endsWith("/pulls")) {
      if (discoveryStatus !== 200) return new Response("private", { status: discoveryStatus });
      const page = Number(u.searchParams.get("page"));
      return page < pages
        ? Response.json([], { headers: { link: '<https://api.github.com/next>; rel="next"' } })
        : Response.json(missed ? [pull] : []);
    }
    if (u.pathname.endsWith("/pulls/7")) return Response.json(pull);
    if (paginated && u.pathname.endsWith("/reviews"))
      return Response.json([], { headers: { link: '<https://api.github.com/next>; rel="next"' } });
    if (fail) return new Response("private", { status: 403 });
    if (u.pathname.endsWith("/check-runs"))
      return Response.json({
        total_count: 1,
        check_runs: [
          {
            app: { id: 10 },
            name: "CI",
            status: "completed",
            conclusion,
            head_sha: sha,
          },
        ],
      });
    return Response.json([]);
  };
  const run = () =>
    syncPulls(
      db,
      {
        repo: "test/example",
        repoId: 2,
        installation: 1,
        branch: "main",
        author: 5,
        origin: "https://inbox.test",
        owners: [9],
        approvals: 1,
        reviewers: [],
        checks: [{ name: "CI", app: 10 }],
      },
      "d".repeat(64),
      "read",
      request,
    );
  assert.deepEqual(await run(), [
    { pr: 7, step: "unavailable", operation: "follow", reason: "access" },
  ]);
  assert.equal(queued, false);
  fail = false;
  assert.deepEqual(await run(), [{ pr: 7, sha, step: "fix-ci" }]);
  assert.deepEqual(await run(), []);
  missed = true;
  pull.head.repo.id = 3;
  assert.deepEqual(await run(), []);
  pull.head.repo.id = 2;
  assert.deepEqual(await run(), [{ pr: 7, sha, step: "fix-ci" }]);

  conclusion = "cancelled";
  assert.deepEqual(await run(), [{ pr: 7, sha, step: "wait-ci", inspectChecks: true }]);
  conclusion = "failure";
  paginated = true;
  assert.deepEqual(await run(), [{ pr: 7, sha, step: "inspect-evidence" }]);
  paginated = false;
  pages = 11;
  queued = true;
  assert.deepEqual(await run(), [{ pr: 7, sha, step: "fix-ci" }]);
  assert.deepEqual(await run(), [{ pr: 7, sha, step: "fix-ci" }]);
  queued = true;
  discoveryStatus = 503;
  assert.deepEqual(await run(), [
    { step: "unavailable", operation: "discovery", reason: "transient" },
    { pr: 7, sha, step: "fix-ci" },
  ]);
  assert.equal(queued, false);
  inboxStatus = 401;
  discoveryStatus = 200;
  pages = 1;
  assert.deepEqual(await run(), [
    { step: "unavailable", operation: "inbox", reason: "access" },
    { pr: 7, sha, step: "fix-ci" },
  ]);
});

test("CLI distinguishes storage and configuration errors without printing private paths", () => {
  for (const [file, stage] of [
    ["private-missing-file", "configuration"],
    ["package.json", "storage"],
  ] as const) {
    const result = spawnSync(
      process.execPath,
      ["scripts/pr-inbox.ts", file, "private-missing-directory/db"],
      { encoding: "utf8" },
    );
    assert.equal(result.status, 1);
    assert.equal(result.stderr.trim(), `PR inbox unavailable during ${stage}.`);
  }
});

test("pending reads rotate fairly across failures and stop on transient errors", async (t) => {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  const reads: number[] = [];
  let status = 403;
  const run = () =>
    syncPulls(
      db,
      {
        origin: "https://inbox.test",
        repo: "a/b",
        repoId: 2,
        installation: 1,
        branch: "main",
        author: 5,
        owners: [],
        approvals: 0,
        reviewers: [],
        checks: [{ name: "CI", app: 1 }],
      },
      "a".repeat(64),
      "read",
      async (url) => {
        const u = new URL(String(url));
        if (u.hostname === "inbox.test") return Response.json([]);
        if (u.pathname.endsWith("/pulls"))
          return Response.json(
            Array.from({ length: 25 }, (_, i) => ({
              number: i + 1,
              state: "open",
              user: { id: 5, type: "Bot" },
              head: {
                sha: "a".repeat(40),
                ref: `hexybot/draft-${"b".repeat(32)}`,
                repo: { id: 2 },
              },
              base: { repo: { id: 2 }, ref: "main" },
            })),
          );
        reads.push(Number(u.pathname.split("/").at(-1)));
        return new Response(null, { status });
      },
    );
  assert.equal((await run()).length, 20);
  status = 429;
  assert.equal((await run()).length, 1);
  assert.equal(reads.at(-1), 21);
  assert.equal((await run()).length, 1);
  assert.equal(reads.at(-1), 22);
  assert.equal(db.prepare("SELECT count(*) AS n FROM pending_pulls").get()?.n, 25);
});

test("persistent timers coalesce hints, recover missing events and retire closed PRs", async (t) => {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  let now = 10000000,
    hints = true,
    closed = false,
    reads = 0,
    limited = false,
    fail = false;
  const head = { sha: "a".repeat(40), repo: { id: 2 }, ref: `hexybot/draft-${"a".repeat(32)}` };
  const request: typeof fetch = async (url, init) => {
    const path = new URL(String(url)).pathname;
    if (path.startsWith("/inbox")) {
      if (JSON.parse(String(init?.body)).ack.length) hints = false;
      return Response.json(hints ? ["e", "f"].map((c) => ({ pr: 7, hash: c.repeat(64) })) : []);
    }
    const pull = {
      number: 7,
      state: closed ? "closed" : "open",
      user: { id: 5, type: "Bot" },
      head,
      base: { repo: { id: 2 }, ref: "main", sha: "b".repeat(40) },
      draft: true,
      mergeable: true,
    };
    if (path.endsWith("/pulls")) return Response.json([]);
    if (path.endsWith("/pulls/7")) {
      reads++;
      if (limited) return new Response(null, { status: 429, headers: { "retry-after": "600" } });
      return fail ? new Response(null, { status: 503 }) : Response.json(pull);
    }
    if (path.endsWith("/check-runs")) return Response.json({ total_count: 0, check_runs: [] });
    return Response.json([]);
  };
  const run = () =>
    syncPulls(
      db,
      {
        repo: "test/example",
        repoId: 2,
        installation: 1,
        branch: "main",
        author: 5,
        origin: "https://inbox.test",
        owners: [9],
        approvals: 1,
        reviewers: [],
        checks: [{ name: "CI", app: 10 }],
        timers: true,
      },
      "d".repeat(64),
      "read",
      request,
      now,
    );
  const first = await run();
  assert.equal(first.length, 1);
  assert.equal(first[0]?.step, "wait-ci");
  assert.equal((first[0] as { due?: number; escalate?: boolean }).due, now + 300000);
  const count = reads;
  assert.deepEqual(await run(), []);
  assert.equal(reads, count);
  now += 1800000;
  assert.equal(((await run())[0] as { due?: number; escalate?: boolean }).escalate, true);
  head.sha = "c".repeat(40);
  hints = true;
  assert.equal(((await run())[0] as { due?: number; escalate?: boolean }).escalate, false);
  fail = true;
  now += 300000;
  assert.equal(((await run())[0] as { due?: number; escalate?: boolean }).due, now + 60000);
  assert.deepEqual(await run(), []);
  now += 60000;
  assert.equal(((await run())[0] as { due?: number; escalate?: boolean }).due, now + 120000);
  fail = false;
  limited = true;
  now += 120000;
  assert.equal((await run())[0]?.step, "unavailable");
  const before = reads;
  hints = true;
  await run();
  assert.equal(reads, before);
  now = Date.now() + 700000;
  limited = false;
  closed = true;
  assert.deepEqual(await run(), []);
  assert.equal(db.prepare("SELECT * FROM pull_timers").get(), undefined);
});
