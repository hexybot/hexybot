import assert from "node:assert/strict";
import test from "node:test";
import { issueGuard, OwnershipHold } from "../src/github/ownership.ts";
import { watch } from "../src/github/watch.ts";

const repo = { repo: "org/project", repoId: 10 },
  head = "a".repeat(40);
function fixture() {
  const issue = { number: 42, state: "open", labels: [{ name: "hexybot:watch" }], assignees: [] };
  const data = {
    linked: true,
    partial: false,
    now: 1000,
    comments: [] as Record<string, unknown>[],
    writes: [] as string[],
    branches: [] as unknown[],
  };
  const request: typeof fetch = async (input, init) => {
    const path = new URL(String(input)).pathname.replace("/repos/org/project", "");
    if (path === "/graphql")
      return Response.json({
        data: {
          repository: {
            databaseId: 10,
            issue: {
              number: 42,
              closedByPullRequestsReferences: {
                pageInfo: { hasNextPage: data.partial },
                nodes: data.linked ? [{ number: 8, repository: { databaseId: 10 } }] : [],
              },
            },
          },
        },
      });
    if (init?.method === "POST" || init?.method === "PATCH") {
      assert.equal(path, init.method === "POST" ? "/issues/42/comments" : "/issues/comments/5");
      data.writes.push(init.method);
      data.comments = [
        {
          id: 5,
          body: JSON.parse(String(init.body)).body,
          updated_at: new Date(data.now).toISOString(),
          user: { login: "github-actions[bot]", type: "Bot" },
        },
      ];
      return Response.json({});
    }
    const routes: Record<string, unknown> = {
      "": { id: 10, full_name: repo.repo, default_branch: "main", archived: false },
      "/commits/main": { sha: head },
      "/issues": [issue],
      "/issues/42": issue,
      "/issues/42/comments": data.comments,
      "/branches": data.branches,
      "/pulls": data.linked
        ? [
            {
              number: 8,
              state: "open",
              base: { ref: "main" },
              head: { ref: "unrelated-name", repo: { id: 10 }, sha: head },
            },
          ]
        : [],
      [`/compare/${head}...${"b".repeat(40)}`]: { files: [{ filename: "lib.ts" }] },
    };
    assert.ok(Object.hasOwn(routes, path), path);
    return Response.json(routes[path]);
  };
  return { issue, data, request, run: () => watch(repo, ["lib.ts"], "fake", request, data.now) };
}
test("scheduled checks reuse a single comment, ask after a day and never release work", async () => {
  const { run, data, issue } = fixture();
  await run();
  await run();
  data.now += 86400000;
  await run();
  await run();
  assert.match(String(data.comments[0]?.body), /still working/);
  data.linked = false;
  await run();
  await run();
  assert.match(String(data.comments[0]?.body), /still need a draft/);
  issue.labels.push({ name: "hexybot:stop" });
  data.linked = true;
  await run();
  assert.deepEqual(data.writes, ["POST", "PATCH", "PATCH"]);
});
test("linked work and overlapping ticket branches block writes, incomplete reads fail closed", async () => {
  const { issue, data, request } = fixture();
  issue.labels = [];
  const gate = issueGuard(repo, "fake", request, "task", ["lib.ts"]);
  let marks = 0;
  const check = () =>
    gate.check(issue, { branch: "main", head }, async () => {
      marks++;
    });
  await assert.rejects(check(), OwnershipHold);
  data.linked = false;
  await check();
  data.branches = [{ name: "fix/issue-42-min", commit: { sha: "b".repeat(40) } }];
  await assert.rejects(check(), OwnershipHold);
  data.partial = true;
  await assert.rejects(check());
  assert.equal(marks, 2);
});
test("only a configured owner can release the watch label", async () => {
  const { issue, data, request } = fixture();
  issue.labels = [];
  data.linked = false;
  let id = 3;
  const gate = issueGuard(
    repo,
    "fake",
    async (url, init) =>
      String(url).includes("/events?")
        ? Response.json([
            { event: "unlabeled", label: { name: "hexybot:watch" }, actor: { type: "User", id } },
          ])
        : request(url, init),
    "task",
    ["lib.ts"],
    [7],
  );
  let marked = 0;
  const check = () =>
    gate.check(issue, { branch: "main", head }, async () => {
      marked++;
    });
  await assert.rejects(check(), OwnershipHold);
  id = 7;
  await check();
  assert.equal(marked, 1);
});

test("ownership still detects new draft titles from matching local branch receipts", async () => {
  const { scanWork } = await import("../src/github/work.ts");
  const key = "d".repeat(32),
    marker = `HexyBot draft for #42 (${key})`;
  for (const mode of ["current", "legacy", "other"]) {
    const pull = {
      number: 7,
      state: "open",
      base: { ref: "main" },
      head: { ref: `hexybot/draft-${key}`, repo: { id: 10 }, sha: head },
      title: mode === "legacy" ? marker : "Add CSV support",
      body: mode === "current" ? `## Details\n\n\`${marker}\`\n\n</details>` : "",
    };
    const result = await scanWork({
      get: async (path) => (path.startsWith("/pulls") ? [pull] : []),
      read: async () => assert.fail(),
      repoId: 10,
      target: { branch: "main", head },
      own: "unrelated",
      match: /issue-42/,
      paths: [],
      previous: [],
      issueNumber: 42,
    });
    assert.deepEqual(result.pulls, mode === "other" ? [] : [7]);
  }
});
test("unassignment reads the issue directly while the label index is stale", async () => {
  const { data, request } = fixture();
  data.linked = false;
  const stale: typeof fetch = async (url, init) =>
    new URL(String(url)).pathname.endsWith("/issues") ? Response.json([]) : request(url, init);
  await watch(repo, ["lib.ts"], "fake", stale, data.now, 42);
  assert.deepEqual(data.writes, ["POST"]);
  assert.match(String(data.comments[0]?.body), /stay paused until an owner takes over/);
});
