import assert from "node:assert/strict";
import { test } from "node:test";
import { hostedDraft } from "../src/hosted-draft.ts";

const owner = { id: 9, login: "maintainer", type: "User" };
const base = "a".repeat(40);
function fixture() {
  const state = { permission: "write", body: "Fix minimum", base, writes: 0 };
  const policy = {
    repo: "example/repo",
    repoId: 7,
    installation: 3,
    owners: [9],
    mode: "approval",
    maxCalls: 1,
    enabled: true,
    paths: ["src/math.js"],
    image: `node@sha256:${"b".repeat(64)}`,
    check: ["node", "--test"],
  };
  const request: typeof fetch = async (url) => {
    const path = new URL(String(url)).pathname;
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
  const run = (approval?: string) =>
    hostedDraft({
      repo: "example/repo",
      repoId: 7,
      ref: "refs/heads/main",
      actor: "maintainer",
      triggeringActor: "maintainer",
      issue: 5,
      approval,
      policy,
      readToken: "read",
      request,
      token: async () => {
        state.writes++;
        return "write";
      },
      prepareImage: async () => {},
      engine: async () => assert.fail("mock publisher decides when to call engine"),
      publish: async (opts) => {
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
