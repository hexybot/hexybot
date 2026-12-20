import assert from "node:assert/strict";
import { test } from "node:test";
import { jobProgress } from "../src/github/job-progress.ts";

function fixture() {
  const env: NodeJS.ProcessEnv = {
    HEXYBOT_PROGRESS: "true",
    HEXYBOT_APP_ID: "42",
    HEXYBOT_BOT_ID: "85",
    GITHUB_RUN_ID: "91",
    GITHUB_RUN_ATTEMPT: "1",
    GITHUB_REPOSITORY: "org/demo",
  };
  const writes: string[] = [];
  const comments: Record<string, unknown>[] = [];
  let pages = false;

  const request: typeof fetch = async (url, init) => {
    const path = new URL(String(url)).pathname;
    const headers = new Headers(init?.headers);
    assert.equal(headers.get("Authorization"), "Bearer mock");
    assert.equal(init?.redirect, "error");
    if (init?.method === "GET") {
      assert.equal(path, "/repos/org/demo/issues/7/comments");
      return Response.json(comments, { headers: pages ? { link: '<next>; rel="next"' } : {} });
    }
    const { body } = JSON.parse(String(init?.body));
    writes.push(init?.method + " " + path);
    const id = init?.method === "POST" ? 100 + comments.length : Number(path.split("/").at(-1));
    const item = {
      id,
      body,
      user: { id: 85, type: "Bot" },
      performed_via_github_app: { id: 42 },
      issue_url: "https://api.github.com/repos/org/demo/issues/7",
    };
    if (init?.method === "POST") comments.push(item);
    else {
      const prior = comments.find((c) => c.id === id);
      assert.ok(prior);
      Object.assign(prior, { body });
    }
    return Response.json(item, { status: init?.method === "POST" ? 201 : 200 });
  };
  const update = jobProgress("draft", 7, async () => "mock", env, request);
  const authorize = async () => {};
  return {
    env,
    writes,
    comments,
    update,
    authorize,
    request,
    paginate() {
      pages = true;
    },
  };
}

test("a draft follows actual stages in a single App comment and stops on completion", async () => {
  const { update, comments, writes, authorize } = fixture();
  for (const [stage, scene] of [
    ["generating", "build"],
    ["verifying", "check"],
    ["revising", "build"],
    ["reviewing", "branch"],
    ["publishing", "deliver"],
  ] as const) {
    await update(stage, authorize);
    assert.equal(comments.length, 1);
    assert.match(String(comments[0]?.body), new RegExp(scene + "-dark.gif"));
  }
  await update("finished", authorize);
  assert.doesNotMatch(String(comments[0]?.body), /picture|approved|passed/i);
  assert.match(String(comments[0]?.body), /actions\/runs\/91/);
  await update("generating", authorize);
  assert.equal(writes.length, 6);
  assert.equal(writes[0], "POST /repos/org/demo/issues/7/comments");
  assert.ok(writes.slice(1).every((w) => w === "PATCH /repos/org/demo/issues/comments/100"));
});

test("ignore a copied marker and fail closed on stale, revoked or incomplete reads", async () => {
  const f = fixture();
  await f.update("baseline", f.authorize);
  const comment = f.comments[0];
  assert.ok(comment);
  comment.user = { id: 99, type: "User" };
  await jobProgress("draft", 7, async () => "mock", f.env, f.request)("verifying", f.authorize);
  assert.equal(f.writes.at(-1), "POST /repos/org/demo/issues/7/comments");
  assert.equal(f.comments.length, 2);
  const latest = f.comments[1];
  assert.ok(latest);
  const newer = jobProgress(
    "draft",
    7,
    async () => "mock",
    { ...f.env, GITHUB_RUN_ID: "92" },
    f.request,
  );
  await newer("generating", f.authorize);
  const before = f.writes.length;
  await f.update("stopped", f.authorize);
  await f.update("baseline", f.authorize);
  await newer("verifying", async () => {
    throw Error("revoked");
  });
  f.paginate();
  await newer("verifying", f.authorize);
  assert.equal(f.writes.length, before);
  assert.match(String(latest.body), /actions\/runs\/92/);
});

test("no progress outside configured App scope, no finish-only posts and no failing the job", async () => {
  const f = fixture();
  await f.update("stopped", f.authorize);
  let accesses = 0;
  for (const env of [
    { HEXYBOT_PROGRESS: "false" },
    { HEXYBOT_BOT_ID: "" },
    { GITHUB_REPOSITORY: "../demo" },
  ]) {
    await jobProgress(
      "review",
      7,
      async () => {
        accesses++;
        return "mock";
      },
      { ...f.env, ...env },
      f.request,
    )("review", f.authorize);
  }
  assert.equal(accesses, 0);
  assert.equal(f.writes.length, 0);
  const off = jobProgress(
    "triage",
    7,
    async () => "mock",
    { ...f.env, HEXYBOT_MOTION: "false" },
    f.request,
  );
  await off("triage", f.authorize);
  assert.match(String(f.comments[0]?.body), /Triaging/);
  assert.doesNotMatch(String(f.comments[0]?.body), /picture/);
  await jobProgress(
    "review",
    7,
    async () => "mock",
    f.env,
    async () => new Response(null, { status: 403 }),
  )("review", f.authorize);
});

test("missing App attribution and misconfigured bot IDs cannot produce duplicate progress posts", async () => {
  for (const change of [
    { performed_via_github_app: null },
    { user: { id: 400, type: "Bot" } },
    { issue_url: "https://api.github.com/repos/org/demo/issues/99" },
  ]) {
    const f = fixture();
    await f.update("baseline", f.authorize);
    const own = f.comments[0];
    assert.ok(own);
    Object.assign(own, change);
    await f.update("generating", f.authorize);
    assert.equal(f.writes.length, 1);
  }
});

test("a review links to the exact attempt, carries the short revision and goes quiet on failure", async () => {
  const { request, env, authorize, comments, writes } = fixture();
  const review = jobProgress("review", 7, async () => "mock", env, request);
  await review("review", authorize, "a".repeat(40));
  const body = String(comments[0]?.body);
  assert.match(body, /branch-dark\.gif/);
  assert.match(body, /branch-light\.png/);
  assert.match(body, /aaaaaaaaaaaa`/);
  assert.match(body, /actions\/runs\/91\/attempts\/1/);
  const retry = jobProgress(
    "review",
    7,
    async () => "mock",
    { ...env, GITHUB_RUN_ATTEMPT: "2" },
    request,
  );
  await retry("review", authorize);
  await review("finished", authorize);
  assert.equal(writes.length, 2);
  await retry("stopped", authorize);
  assert.match(String(comments[0]?.body), /Review run stopped/);
  assert.doesNotMatch(String(comments[0]?.body), /picture|\.gif/);
});

test("an ambiguous creation cannot cause another POST in the same draft", async () => {
  const { env, authorize } = fixture();
  let posts = 0;
  const update = jobProgress(
    "draft",
    7,
    async () => "mock",
    env,
    async (_url, init) => {
      if (init?.method === "GET") return Response.json([]);
      posts++;
      throw Error("lost response");
    },
  );
  await update("generating", authorize);
  await update("verifying", authorize);
  assert.equal(posts, 1);
});
