import assert from "node:assert/strict";
import { test } from "node:test";
import { hostedDraft } from "../src/hosted-draft.ts";
import type { Repair } from "../src/intake.ts";

const owner = { id: 9, login: "maintainer", type: "User" };
const base = "a".repeat(40);
function fixture(quorum = 1, team?: import("../src/teams.ts").Plan, maxCalls = 1) {
  const state = {
    vote: "@hexybot approve",
    second: false,
    goal: "",
    permission: "write",
    body: "Fix minimum",
    base,
    writes: 0,
  };
  const policy = {
    repo: "example/repo",
    repoId: 7,
    installation: 3,
    owners: [9, 10],
    mode: "approval",
    maxCalls,
    enabled: true,
    paths: ["src/math.js"],
    image: `node@sha256:${"b".repeat(64)}`,
    check: ["node", "--test"],
  };
  const request: typeof fetch = async (url) => {
    const path = new URL(String(url)).pathname;
    const other = { ...owner, id: 10, login: "another" };
    if (path.endsWith("/another/permission"))
      return Response.json({ permission: "write", user: other });
    if (path.endsWith("/issues/5/comments"))
      return Response.json(
        [owner, state.second ? other : owner].map((user, i) => ({
          id: 22 + i,
          body: state.vote,
          user,
          created_at: "now",
          updated_at: "now",
        })),
      );
    if (path.endsWith("/issues/comments/22"))
      return Response.json({
        id: 22,
        body: state.vote,
        user: owner,
        issue_url: "https://api.github.com/repos/example/repo/issues/5",
        created_at: "now",
        updated_at: "now",
      });
    if (path.includes("/contents/src/math.js"))
      return Response.json({ type: "file", sha: "c".repeat(40) });
    if (path.endsWith("/permission"))
      return Response.json({ permission: state.permission, user: owner });
    if (path.endsWith("/issues/5"))
      return Response.json({
        id: 88,
        number: 5,
        state: "open",
        title: "Update minimum",
        body: state.body,
      });
    if (path.endsWith("/commits/main")) return Response.json({ sha: state.base });
    if (path === "/repos/example/repo")
      return Response.json({ id: 7, full_name: "example/repo", default_branch: "main" });
    throw new Error("unexpected endpoint");
  };
  const run = (
    approval?: string,
    decision?: { base: string; title: string; body: string; comment: number },
    repair?: { base: string; rule: Repair },
  ) =>
    hostedDraft({
      repo: "example/repo",
      repoId: 7,
      ref: "refs/heads/main",
      actor: "maintainer",
      triggeringActor: "maintainer",
      issue: 5,
      approval,
      decision,
      quorum,
      repair,
      policy,
      team,
      readToken: "read",
      request,
      token: async () => {
        state.writes++;
        return "write";
      },
      prepareImage: async () => {},
      engine: async () => assert.fail("mock publisher decides when to call engine"),
      publish: async (opts) => {
        state.goal = opts.goal;
        await opts.authorize();
        return { url: "https://github.com/example/repo/pull/9", tree: "c".repeat(40) };
      },
    });
  return { state, run };
}
test("preview cannot mint a write token and stale approvals stop before any writes", async () => {
  const { state, run } = fixture();
  const preview = await run();
  assert.equal(preview.base, base);
  assert.ok(preview.approval);
  assert.equal(state.writes, 0);
  assert.equal((await run(preview.approval)).url, "https://github.com/example/repo/pull/9");
  for (const change of ["body", "base", "permission"] as const) {
    const f = fixture();
    const proposal = await f.run();
    f.state[change] = change === "permission" ? "read" : "d".repeat(40);
    await assert.rejects(f.run(proposal.approval));
    assert.equal(f.state.writes, 0);
  }
});

test("approval comment must still match the issue, actor and pinned revision", async () => {
  const f = fixture();
  const decision = { base, title: "Update minimum", body: "Fix minimum", comment: 22 };
  await assert.rejects(f.run(undefined, { ...decision, body: "different" }));
  assert.equal(f.state.writes, 0);
  assert.ok((await f.run(undefined, decision)).url);
});

test("public reports can trigger only the trusted repair of a pinned bad blob", async () => {
  const f = fixture();
  f.state.permission = "read";
  f.state.body =
    "### Smallest reproduction\nReproduce on zero\n### Expected and actual behavior\nReceived one instead of zero";
  const rule = {
    signature: "Received one instead",
    path: "src/math.js",
    blob: "c".repeat(40),
    goal: "Restore minimum behavior",
  };
  await assert.rejects(f.run(undefined, undefined, { base, rule: { ...rule, blob: base } }));
  assert.equal(f.state.writes, 0);
  assert.ok((await f.run(undefined, undefined, { base, rule })).url);
  assert.equal(f.state.goal, rule.goal);
});

test("quorum binds distinct owners to the same preview and blocks manual bypass", async () => {
  const f = fixture(2);
  const preview = await f.run();
  await assert.rejects(f.run(preview.approval));
  const decision = { base, title: "Update minimum", body: "Fix minimum", comment: 22 };
  f.state.vote = `@hexybot approve ${preview.approval}`;
  assert.equal((await f.run(undefined, decision)).url, undefined);
  assert.equal(f.state.writes, 0);
  f.state.second = true;
  assert.ok((await f.run(undefined, decision)).url);
  f.state.body = "another goal";
  await assert.rejects(f.run(undefined, { ...decision, body: f.state.body }));
});
test("team cost and roster bind to approval before minting", async () => {
  const profile = {
    profile: "default",
    provider: "command-code" as const,
    model: "mock",
    secret: "HEXYBOT_MODEL_KEY",
  };
  const team = {
    name: "team",
    mode: "team" as const,
    calls: 3,
    members: [profile, { ...profile, profile: "edge" }],
  };
  await assert.rejects(fixture(1, team).run());
  const first = await fixture(1, team, 3).run();
  const changed = fixture(1, { ...team, members: [profile, { ...profile, profile: "second" }] }, 3);
  await assert.rejects(changed.run(first.approval));
  assert.equal(changed.state.writes, 0);
});
