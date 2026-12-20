import assert from "node:assert/strict";
import test from "node:test";
import { Rest } from "../src/github/rest.ts";
import { assess, bestProfile, inspect, render } from "../src/second-opinion.ts";

function fixture(pr = true, label = !pr) {
  const user = { login: "sam", id: 5, type: "User" };
  const repo = { id: 1, full_name: "org/app", default_branch: "main", owner: { id: 2 } };
  const issue = {
    number: 3,
    id: 4,
    state: "closed",
    title: "Empty list",
    body: "Check the result",
    pull_request: pr ? {} : undefined,
    labels: [{ name: "hexybot:secondopinon" }],
  };
  const comment = {
    id: 6,
    user,
    created_at: "t",
    updated_at: "t",
    body: "@hexybot secondopinion",
    issue_url: "https://api.github.com/repos/org/app/issues/3",
  };
  const pull = {
    ...issue,
    merged: true,
    changed_files: 1,
    base: { repo, sha: "a".repeat(40), ref: "main" },
    head: { repo, sha: "b".repeat(40) },
  };
  const permission = { user, permission: "write" };
  const routes: Record<string, unknown> = {
    "/issues/3": issue,
    "/pulls/3": pull,
    "/issues/comments/6": comment,
    "/collaborators/sam/permission": permission,
    "/issues/3/comments": [{ body: "Prior discussion" }],
    "/pulls/3/comments": [],
    "/pulls/3/reviews": [],
    "/pulls/3/files": [
      { filename: "a.ts", patch: "@@ -0,0 +1 @@\n+return a[0];", additions: 1, deletions: 0 },
    ],
  };
  const api = new Rest("fake", async (url) =>
    Response.json(routes[new URL(String(url)).pathname.slice("/repos/org/app".length)]),
  );
  const event = !label
    ? { action: "created", comment, issue }
    : { action: "labeled", label: issue.labels[0], issue, pull_request: pr ? pull : undefined };
  const read = () =>
    inspect({
      api,
      event: { ...event, repository: repo, sender: user },
      name: !label ? "issue_comment" : pr ? "pull_request_target" : "issues",
      actor: "sam",
      repo: "org/app",
      repoId: 1,
      ownerId: 2,
      access: async () => ({ review: true }),
    });
  return { read, issue, pull, permission, comment, routes };
}
test("merged PR second opinion checks the historical diff against previous feedback", async () => {
  const f = fixture();
  const input = await f.read();
  const result = await assess(input, async (system, data) => {
    assert.match(system, /missed/);
    assert.match(data, /Prior discussion/);
    assert.match(data, /return a/);
    return '{"findings":[]}';
  });
  assert.match(render(input, result), /Second opinion/);
  f.pull.head.sha = "c".repeat(40);
  const changed = await f.read();
  assert.throws(() => render(changed, result));
});
test("closed issue label checks for missed requirements and rejects stale requests", async () => {
  const f = fixture(false);
  const input = await f.read();
  const result = await assess(input, async () =>
    JSON.stringify({ message: "Missing empty case." }),
  );
  assert.match(render(input, result), /Missing empty case/);
  assert.throws(() => render(input, { ...result, answer: { message: "@everyone" } }));
  f.issue.labels = [];
  await assert.rejects(f.read);
});
test("revoked permission and edited comments cannot request a second opinion", async () => {
  const f = fixture();
  f.permission.permission = "read";
  await assert.rejects(f.read);
  f.permission.permission = "admin";
  f.comment.updated_at = "later";
  await assert.rejects(f.read);
});
test("prefer configured Astra, then deep, then the default with credentials", () => {
  const env = {
    HEXYBOT_MODEL_KEY: "fake",
    HEXYBOT_REVIEW_PROFILES: JSON.stringify({
      deep: { provider: "command-code", model: "deep", secret: "HEXYBOT_MODEL_KEY" },
      astra: { provider: "openai", model: "gpt-6.3-astra", secret: "HEXYBOT_MODEL_KEY_DEEP" },
    }),
  };
  assert.equal(bestProfile(env).profile, "deep");
  assert.equal(bestProfile({ ...env, HEXYBOT_MODEL_KEY_DEEP: "fake" }).profile, "astra");
});

test("canonical PR label accepts an open PR and blocks a fork", async () => {
  const f = fixture(true, true);
  f.issue.state = f.pull.state = "open";
  assert.ok(f.issue.labels[0]);
  f.issue.labels[0].name = "hexybot:secondopinion";
  const input = await f.read();
  assert.equal(input.request, "hexybot:secondopinion");
  f.pull.head.repo = { ...f.pull.head.repo, id: 12 };
  await assert.rejects(f.read);
});

test("closed issue comment accepts screened evidence and rejects changes", async () => {
  const f = fixture(false, false);
  const input = await f.read();
  const result = await assess(JSON.parse(JSON.stringify(input)), async () =>
    JSON.stringify({ message: "Check empty input." }),
  );
  assert.match(render(input, result), /Check empty input/);
  f.issue.body = "New requirements";
  const updated = await f.read();
  assert.throws(() => render(updated, result));
});

test("Astra second opinions request medium effort on the OpenAI route", async () => {
  const { chat } = await import("../src/review.ts");
  const engine = chat(
    { provider: "openai", model: "gpt-6.3-astra" },
    "fake",
    async (_url, init) => {
      assert.equal(JSON.parse(String(init?.body)).reasoning_effort, "medium");
      return Response.json({ choices: [{ finish_reason: "stop", message: { content: "{}" } }] });
    },
    undefined,
    {},
    "second-opinion",
  );
  assert.equal(await engine("system", "{}", AbortSignal.timeout(1000)), "{}");
});

test("empty and fully skipped PRs explain missing coverage without inference", async () => {
  for (const empty of [true, false]) {
    const f = fixture();
    f.pull.changed_files = empty ? 0 : 1;
    f.routes["/pulls/3/files"] = empty
      ? []
      : [{ filename: "image.png", additions: 0, deletions: 0 }];
    const input = await f.read();
    const result = await assess(input, async () => assert.fail("unexpected inference"));
    assert.match(render(input, result), empty ? /no changed files/ : /no eligible text patches/);
  }
});

test("discussion excerpts stop before an unterminated HTML marker", async () => {
  const f = fixture();
  f.routes["/issues/3/comments"] = [{ body: "Visible evidence <!-- private metadata" }];
  assert.deepEqual((await f.read()).feedback, [{ body: "Visible evidence" }]);
});
