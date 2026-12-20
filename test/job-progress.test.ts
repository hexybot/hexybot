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

test("stale work can retire only its own active note and cannot publish another stage", async () => {
  for (const [kind, stage, reason] of [
    ["draft", "verifying", "Default branch advanced"],
    ["triage", "triage", "Issue edited"],
    ["review", "review", "PR head changed"],
  ] as const) {
    const f = fixture();
    const update = jobProgress(kind, 7, async () => "mock", f.env, f.request);
    const stale = async () => {
      throw new Error(reason);
    };
    await update(stage, f.authorize);
    await update(stage === "verifying" ? "publishing" : stage, stale, "a".repeat(40));
    assert.equal(f.writes.length, 1);
    await update("stopped", stale);
    assert.deepEqual(f.writes, [
      "POST /repos/org/demo/issues/7/comments",
      "PATCH /repos/org/demo/issues/comments/100",
    ]);
    assert.match(String(f.comments[0]?.body), /91:1:closed -->[\s\S]+run stopped/);
    assert.doesNotMatch(String(f.comments[0]?.body), /picture|gif|approved/i);
    await update("finished", stale);
    assert.equal(f.writes.length, 2);
  }
});

test("review finish retires its own note after the live PR head changes", async (t) => {
  const { generateKeyPairSync } = await import("node:crypto");
  const { mkdtempSync, writeFileSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const f = fixture();
  const base = "b".repeat(40),
    head = "a".repeat(40);
  const dir = mkdtempSync(join(tmpdir(), "hexy-finish-"));
  const eventPath = join(dir, "event.json");
  const oldEnv = process.env,
    oldFetch = globalThis.fetch,
    exit = process.exitCode;
  t.after(() => {
    process.env = oldEnv;
    globalThis.fetch = oldFetch;
    process.exitCode = exit;
    rmSync(dir, { recursive: true, force: true });
  });
  const owner = { id: 41 },
    repository = { id: 12, full_name: "org/demo", owner, default_branch: "main" };
  const sender = { id: 8, type: "User", login: "maintainer" };
  const pr = {
    number: 7,
    state: "open",
    draft: false,
    head: { repo: repository, sha: head },
    base: { repo: repository, sha: base, ref: "main" },
    changed_files: 1,
  };
  writeFileSync(
    eventPath,
    JSON.stringify({ action: "opened", sender, repository, pull_request: pr }),
  );
  const auth = { base, head, number: 7, commentId: 0 };
  const packet = Buffer.from(JSON.stringify({ auth, files: [{ path: "file.ts" }] })).toString(
    "base64",
  );
  process.env = {
    ...f.env,
    GITHUB_REPOSITORY_ID: "12",
    GITHUB_REPOSITORY_OWNER_ID: "41",
    GITHUB_EVENT_NAME: "pull_request_target",
    GITHUB_EVENT_PATH: eventPath,
    GITHUB_SHA: base,
    GITHUB_WORKFLOW_SHA: base,
    GITHUB_REF: "refs/heads/main",
    GITHUB_ACTOR: sender.login,
    GITHUB_TRIGGERING_ACTOR: sender.login,
    HEXYBOT_AUTO_REVIEW: "all",
    HEXYBOT_INSTALLATION_ID: "3",
    HEXYBOT_APP_PRIVATE_KEY: generateKeyPairSync("rsa", { modulusLength: 2048 })
      .privateKey.export({ format: "pem", type: "pkcs8" })
      .toString(),
    INPUT_PROVIDER: "command-code",
    INPUT_PHASE: "finish",
    INPUT_PACKET: packet,
    "INPUT_GITHUB-TOKEN": "reader",
    "INPUT_REVIEW-FAILED": "true",
  };
  const update = jobProgress("review", 7, async () => "mock", f.env, f.request);
  await update("review", f.authorize, head);
  let revoked = 0;
  globalThis.fetch = async (url, init) => {
    const path = new URL(String(url)).pathname;
    if (path.endsWith("/permission")) return Response.json({ user: sender, permission: "write" });
    if (path.endsWith("/pulls/7"))
      return Response.json({ ...pr, head: { ...pr.head, sha: "c".repeat(40) } });
    if (path === "/app/installations/3/access_tokens")
      return Response.json({ token: "mock" }, { status: 201 });
    if (path === "/installation/token") {
      revoked++;
      return new Response(null, { status: 204 });
    }
    return f.request(url, init);
  };
  const entry = new URL(
    oldEnv.TEST_DIST ? "../dist/action/index.js" : "../src/action.ts",
    import.meta.url,
  );
  await import(entry.href + "?stale-review-finish");
  assert.match(String(f.comments[0]?.body), /Review run stopped/);
  assert.doesNotMatch(String(f.comments[0]?.body), /picture/);
  assert.equal(revoked, 1);
  assert.ok(!process.exitCode);
});

test("a progress note displaced by later discussion can still be closed with a complete read", async () => {
  const f = fixture();
  await f.update("baseline", f.authorize);
  const first = Array.from({ length: 100 }, (_, i) => ({ id: 300 + i, body: "Comment" }));
  const update = jobProgress(
    "draft",
    7,
    async () => "mock",
    f.env,
    async (url, init) => {
      if (init?.method === "GET" && !new URL(String(url)).searchParams.has("page"))
        return Response.json(first, {
          headers: { link: '<https://api.github.com/next>; rel="next"' },
        });
      return f.request(url, init);
    },
  );
  await update("stopped", f.authorize);
  assert.match(String(f.comments[0]?.body), /Draft run stopped/);
});

test("delayed review jobs cannot overwrite or close a newer run on the same PR", async () => {
  const f = fixture();
  const review = (id: string) =>
    jobProgress("review", 7, async () => "mock", { ...f.env, GITHUB_RUN_ID: id }, f.request);
  const prior = review("91");
  const latest = review("92");
  await prior("review", f.authorize);
  await latest("review", f.authorize);
  await prior("stopped", f.authorize);
  await prior("review", f.authorize);
  assert.equal(f.writes.length, 2);
  assert.match(String(f.comments[0]?.body), /review:92:1:active/);
  await latest("finished", f.authorize);
  await prior("finished", f.authorize);
  assert.equal(f.comments.length, 1);
  assert.match(String(f.comments[0]?.body), /review:92:1:closed/);
  assert.equal(f.writes.length, 3);
});

test("closed progress notes point to the next decision without claiming an outcome", async () => {
  for (const [kind, start, next] of [
    ["draft", "generating", /maintainer.*draft.*required CI/i],
    ["triage", "triage", /owner.*recommendation/i],
    ["review", "review", /author.*coverage/i],
  ] as const) {
    for (const end of ["finished", "stopped"] as const) {
      const f = fixture();
      const update = jobProgress(kind, 7, async () => "mock", f.env, f.request);
      await update(start, f.authorize);
      await update(end, f.authorize);
      const body = String(f.comments[0]?.body);
      assert.match(body, /HexyBot · .* run (finished|stopped)/);
      assert.match(body, end === "finished" ? next : /check.*run.*before retrying/i);
      assert.doesNotMatch(body, /approved|passed|ready for QA|merged/i);
      assert.equal(f.writes.length, 2);
    }
  }
});
