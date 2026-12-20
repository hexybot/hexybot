import assert from "node:assert/strict";
import test from "node:test";
import { authorizedTag, confirmedMerge, mergeVerified } from "../src/sources/completion.ts";

const tag = {
  createdAt: "2026-01-01T00:00:00Z",
  actorId: "owner",
  addedLabelIds: ["bot"],
  removedLabelIds: null,
};
test("only a current trusted label authorizes the ticket", () => {
  const rule = { label: "bot", ignore: "stop", route: "mobile", state: "ready" };
  const allowed = (nodes: unknown[]) =>
    authorizedTag({ nodes, pageInfo: { hasNextPage: false } }, ["owner"], rule);
  assert.ok(allowed([tag]));
  assert.ok(!allowed([{ ...tag, actorId: "other" }]));
  for (const newer of [
    { updatedDescription: true },
    { toTitle: "other" },
    { addedLabelIds: ["mobile"] },
    { removedLabelIds: ["bot"] },
    { fromAssigneeId: "other" },
    { fromDelegate: { id: "other" } },
    { toTeamId: "team" },
    { archived: false },
    { trashed: false },
    { addedLabelIds: ["bot"], actorId: "other" },
  ])
    assert.ok(!allowed([tag, { ...newer, createdAt: "2026-01-02T00:00:00Z" }]));
  assert.throws(() =>
    authorizedTag({ nodes: [tag], pageInfo: { hasNextPage: true } }, ["owner"], rule),
  );
});
const sha = "a".repeat(40),
  base = "b".repeat(40),
  tree = "c".repeat(40),
  merge = "d".repeat(40);
const target = {
  repo: "org/app",
  repoId: 3,
  pr: 7,
  sha,
  base,
  branch: "main",
  key: "e".repeat(64),
  author: 4,
};
test("merge pins the verified head and refuses stale, blocked or incomplete evidence", async () => {
  const pull = {
    id: "PR",
    state: "OPEN",
    isDraft: false,
    headRefOid: sha,
    baseRefOid: base,
    baseRefName: "main",
    headRefName: "hexybot/draft-" + target.key.slice(0, 32),
    headRepository: { databaseId: 3 },
    author: { databaseId: 4 },
    reviewDecision: "APPROVED",
    autoMergeRequest: null,
    isInMergeQueue: false,
    mergeStateStatus: "CLEAN",
    reviewThreads: { pageInfo: { hasNextPage: false }, nodes: [] },
  };
  let writes = 0;
  const run = (override: object, allow = true) =>
    mergeVerified({
      ...target,
      authorize: async () => {
        assert.ok(allow);
      },
      token: "token",
      request: async (_, init) => {
        const { query, variables } = JSON.parse(String(init?.body));
        if (query.includes("mutation")) {
          writes++;
          assert.equal(variables.sha, sha);
          return Response.json({
            data: { mergePullRequest: { pullRequest: { merged: true, headRefOid: sha } } },
          });
        }
        return Response.json({
          data: {
            repository: { databaseId: 3, isPrivate: true, pullRequest: { ...pull, ...override } },
          },
        });
      },
    });
  for (const patch of [
    { headRefOid: base },
    { baseRefOid: sha },
    { isDraft: true },
    { reviewDecision: "CHANGES_REQUESTED" },
    { mergeStateStatus: "BLOCKED" },
    { autoMergeRequest: { enabledAt: "yesterday" } },
    { isInMergeQueue: true },
    { autoMergeRequest: undefined },
    { reviewThreads: { nodes: [{ isResolved: false }], pageInfo: { hasNextPage: false } } },
  ])
    await assert.rejects(run(patch));
  await assert.rejects(run({}, false));
  assert.equal(writes, 0);
  await run({});
  assert.equal(writes, 1);
});
test("completion requires the tested tree on the default branch after a squash", async () => {
  const pr = {
    number: 7,
    merged: true,
    state: "closed",
    merge_commit_sha: merge,
    user: { id: 4, type: "Bot" },
    head: { sha, ref: "hexybot/draft-" + target.key.slice(0, 32), repo: { id: 3 } },
    base: { ref: "main", repo: { id: 3 } },
  };
  const run = (actual: string, tip: string) =>
    confirmedMerge(
      { ...target, tree },
      async (path) =>
        path.startsWith("/pulls/")
          ? pr
          : { sha: merge, tree: { sha: actual }, parents: [{ sha: base }] },
      tip,
    );
  await assert.rejects(run(sha, merge));
  await assert.rejects(run(tree, base));
  assert.equal(await run(tree, merge), merge);
});

test("return a failing ready PR to draft only while its verified head is current", async () => {
  const { returnToDraft } = await import("../src/sources/completion.ts");
  let writes = 0;
  const run = (current: string) =>
    returnToDraft({
      ...target,
      token: "token",
      authorize: async () => {},
      request: async (_, init) => {
        if (String(init?.body).includes("mutation")) {
          writes++;
          return Response.json({
            data: {
              convertPullRequestToDraft: {
                pullRequest: { id: "P", headRefOid: sha, isDraft: true },
              },
            },
          });
        }
        return Response.json({
          data: {
            repository: {
              databaseId: 3,
              isPrivate: true,
              pullRequest: {
                id: "P",
                state: "OPEN",
                isDraft: false,
                headRefOid: current,
                baseRefOid: base,
                headRepository: { databaseId: 3 },
                author: { databaseId: 4 },
                headRefName: "hexybot/draft-" + target.key.slice(0, 32),
                baseRefName: "main",
              },
            },
          },
        });
      },
    });
  await assert.rejects(run(base));
  assert.equal(writes, 0);
  await run(sha);
  assert.equal(writes, 1);
});
