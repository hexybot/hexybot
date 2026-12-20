import assert from "node:assert/strict";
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
  const request: typeof fetch = async (url, init) => {
    const u = new URL(String(url));
    if (u.hostname === "inbox.test") {
      assert.equal(init?.redirect, "error");
      assert.equal(new Headers(init?.headers).get("authorization"), `Bearer ${"d".repeat(64)}`);
      if (JSON.parse(String(init?.body)).ack.length) queued = false;
      return Response.json(queued ? [{ pr: 7, hash: "f".repeat(64) }] : []);
    }
    assert.equal(u.hostname, "api.github.com");
    assert.equal(new Headers(init?.headers).get("authorization"), "Bearer read");
    if (u.pathname.endsWith("/pulls")) return Response.json(missed ? [pull] : []);
    if (u.pathname.endsWith("/pulls/7")) return Response.json(pull);
    if (fail) throw Error("private");
    if (u.pathname.endsWith("/check-runs"))
      return Response.json({
        total_count: 1,
        check_runs: [
          {
            app: { id: 10 },
            name: "CI",
            status: "completed",
            conclusion: "failure",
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
  assert.deepEqual(await run(), [{ pr: 7, step: "unavailable" }]);
  assert.equal(queued, false);
  fail = false;
  assert.deepEqual(await run(), [{ pr: 7, sha, step: "fix-ci" }]);
  assert.deepEqual(await run(), []);
  missed = true;
  pull.head.repo.id = 3;
  assert.deepEqual(await run(), []);
  pull.head.repo.id = 2;
  assert.deepEqual(await run(), [{ pr: 7, sha, step: "fix-ci" }]);
});
