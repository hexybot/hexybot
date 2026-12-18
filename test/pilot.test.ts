import assert from "node:assert/strict";
import { test } from "node:test";
import { pilot } from "../src/pilot.ts";

function fixture(kind: "issue" | "pr" = "issue") {
  const scope = {
    repo: "org/sandbox",
    repoId: 41,
    actor: 7,
    kind,
    head: "a".repeat(40),
    branch: "test/hexybot-1234",
  };
  let item: Record<string, unknown> = {};
  let writes = 0;
  const request: typeof fetch = async (url, init) => {
    const path = new URL(String(url)).pathname;
    if (path === "/user") return Response.json({ id: 7 });
    if (path === "/repos/org/sandbox")
      return Response.json({
        id: 41,
        private: true,
        default_branch: "main",
        full_name: scope.repo,
      });
    if (path.includes("/git/ref/heads/")) return Response.json({ object: { sha: scope.head } });
    if (init?.method === "POST") {
      const payload = JSON.parse(String(init.body));
      item = {
        ...payload,
        number: 8,
        id: 305,
        state: "open",
        user: { id: 7 },
        comments: 0,
        review_comments: 0,
        merged: false,
        assignees: [],
        head: { ref: scope.branch, sha: scope.head, repo: { id: 41 } },
      };
      return Response.json(item, { status: 201 });
    }
    if (path.endsWith("/reviews")) return Response.json([]);
    if (init?.method === "PATCH") {
      writes++;
      assert.deepEqual(JSON.parse(String(init.body)), { state: "closed" });
      item.state = "closed";
      throw Error("response lost");
    }
    if (path.endsWith("/issues")) return Response.json(item.state === "open" ? [item] : []);
    return Response.json(item);
  };
  return {
    scope,
    request,
    change: (data: object) => Object.assign(item, data),
    writes: () => writes,
  };
}
for (const kind of ["issue", "pr"] as const)
  test(`closes only the created ${kind} after failed verification and reconciles a lost response`, async () => {
    const f = fixture(kind);
    const receipts: unknown[] = [];
    const result = await pilot(
      f.scope,
      "token",
      f.request,
      (r) => receipts.push(r),
      async () => {
        throw Error("check failed");
      },
    );
    assert.equal(result.verified, false);
    assert.equal(result.clean, true);
    assert.equal(f.writes(), 1);
    assert.ok(receipts.length >= 2);
  });
for (const change of [
  { comments: 1 },
  { user: { id: 8 } },
  { body: "edited" },
  { draft: false },
  { head: { sha: "b".repeat(40) } },
  { assignees: [{ id: 9 }] },
])
  test(`preserves changed work ${Object.keys(change)[0]}`, async () => {
    const f = fixture("pr");
    const result = await pilot(
      f.scope,
      "token",
      f.request,
      () => {},
      async () => {
        f.change(change);
      },
    );
    assert.equal(result.clean, false);
    assert.equal(f.writes(), 0);
  });
