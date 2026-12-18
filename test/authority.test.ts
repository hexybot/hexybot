import assert from "node:assert/strict";
import { test } from "node:test";
import { authority, authorizeTakeover, canReview } from "../src/github/authority.ts";

const sha = "a".repeat(40),
  base = "b".repeat(40),
  revision = "c".repeat(40);
const repo = "org/project";
const scope = { repo, repoId: 7, ownerId: 3, bot: 99 };
const person = { type: "User", login: "owner", id: 22 };
const pull = {
  number: 9,
  user: person,
  state: "open",
  changed_files: 1,
  head: { repo: { id: 7 }, sha, ref: "feature" },
  base: { repo: { id: 7 }, sha: base, ref: "main" },
};
function fixture() {
  const state = {
    path: "src/item.ts",
    owner: "@owner",
    previous: "",
    status: "modified",
    head: sha,
    edited: false,
    role: "write",
    policy: { review: true, takeover: true, merge: false, deploy: false },
  };
  const read: typeof fetch = async (url, init) => {
    assert.equal(init?.method, "GET");
    const { pathname, search } = new URL(String(url));
    const file = (s: string) =>
      Response.json({
        type: "file",
        encoding: "base64",
        content: Buffer.from(s).toString("base64"),
      });
    switch (pathname) {
      case "/repos/org/.github":
        return Response.json({
          owner: { id: 3 },
          full_name: "org/.github",
          default_branch: "main",
        });
      case "/repos/org/.github/git/ref/heads/main":
        return Response.json({ ref: "refs/heads/main", object: { type: "commit", sha: revision } });
      case "/repos/org/.github/contents/hexybot.json":
        assert.equal(search, `?ref=${revision}`);
        return file(JSON.stringify({ ownerId: 3, repositories: { "7": state.policy } }));
      case "/repos/org/project":
        return Response.json({ id: 7, owner: { id: 3 }, full_name: repo, default_branch: "main" });
      case "/repos/org/project/git/ref/heads/main":
        return Response.json({ ref: "refs/heads/main", object: { type: "commit", sha: base } });
      case "/repos/org/project/pulls/9":
        return Response.json({ ...pull, head: { ...pull.head, sha: state.head } });
      case "/repos/org/project/pulls/9/files":
        return Response.json([
          {
            filename: state.path,
            status: state.status,
            ...(state.previous ? { previous_filename: state.previous } : {}),
          },
        ]);
      case "/repos/org/project/contents/.github/CODEOWNERS":
        assert.equal(search, `?ref=${base}`);
        return file(`/src/ ${state.owner}`);
      case "/repos/org/project/issues/comments/55":
        return Response.json({
          id: 55,
          user: person,
          issue_url: "https://api.github.com/repos/org/project/issues/9",
          created_at: "t",
          updated_at: state.edited ? "u" : "t",
          body: `@hexybot takeover ${sha} ${base}`,
        });
      case "/repos/org/project/collaborators/owner/permission":
        return Response.json({ permission: state.role, user: person });
      default:
        return assert.fail(pathname);
    }
  };
  return { state, read };
}
test("no organization grants means own managed branches only", async () => {
  const a = await authority(scope, "", [], fetch);
  assert.equal(canReview(pull, a), false);
  assert.equal(
    canReview(
      {
        ...pull,
        user: { id: 99, type: "Bot" },
        head: { ...pull.head, ref: `hexybot/draft-${"1".repeat(32)}` },
      },
      a,
    ),
    true,
  );
  assert.equal(canReview({ ...pull, user: { id: 99, type: "Bot" } }, a), false);
});
test("trusted org policy can be narrowed but never widened by repo settings", async () => {
  const { read } = fixture();
  const access = await authority(scope, "org", ["takeover"], read);
  assert.equal(canReview(pull, access), true);
  assert.equal(access.takeover, false);
  assert.equal(access.merge, false);
  await assert.rejects(authority(scope, "org", ["enable-merge"], read));
});
test("only a current direct code owner of every original and changed path can take over", async () => {
  for (const change of [
    {},
    { role: "read" },
    { edited: true },
    { previous: "private/old" },
    { status: "renamed" },
    { owner: "@other" },
    { head: "d".repeat(40) },
    { path: ".github/CODEOWNERS" },
    { path: "src/hexybot.yml" },
  ]) {
    const { state, read } = fixture();
    Object.assign(state, change);
    const run = () => authorizeTakeover(scope, 9, 55, "read", "org", [], read);
    if (Object.keys(change).length) await assert.rejects(run());
    else assert.equal((await run()).head, sha);
  }
});

test("takeover waits without writing and only merges a green protected approved head", async () => {
  const { takeover } = await import("../src/takeover.ts");
  for (const mode of [
    "wait",
    "feedback",
    "sync",
    "request",
    "readonly",
    "merge",
    "lost",
    "unprotected",
    "pending",
    "revoked",
    "blocked",
    "repair",
  ]) {
    const f = fixture();
    f.state.policy.merge = mode !== "readonly";
    Object.assign(f.state.policy, {
      repair: ["repair", "sync", "request", "feedback"].includes(mode),
    });
    let written = 0,
      repairs = 0;
    const request: typeof fetch = async (url, init) => {
      const path = new URL(String(url)).pathname;
      if (path.endsWith("/update-branch") || path.endsWith("/requested_reviewers")) {
        assert.deepEqual(
          JSON.parse(String(init?.body)),
          mode === "sync" ? { expected_head_sha: sha } : { reviewers: ["peer"] },
        );
        assert.equal(init?.method, mode === "sync" ? "PUT" : "POST");
        written++;
        return Response.json({}, { status: mode === "sync" ? 202 : 201 });
      }
      if (path.endsWith("/collaborators/peer/permission"))
        return Response.json({
          user: { id: 33, type: "User", login: "peer" },
          permission: "write",
        });
      if (init?.method === "PUT") {
        assert.equal(path, "/repos/org/project/pulls/9/merge");
        assert.deepEqual(JSON.parse(String(init.body)), { sha, merge_method: "squash" });
        written++;
        if (mode === "lost") throw Error("lost response");
        return Response.json({ merged: true, sha: "d".repeat(40) });
      }
      if (path.endsWith("/branches/main"))
        return Response.json({ protected: mode !== "unprotected" });
      if (path.endsWith("/pulls/9"))
        return Response.json({
          ...pull,
          ...(mode === "lost" && written
            ? { merged: true, merge_commit_sha: "d".repeat(40), state: "closed" }
            : {}),
          draft: false,
          mergeable: true,
          mergeable_state: mode === "sync" ? "behind" : "clean",
          requested_reviewers: mode === "pending" ? [person] : [],
          requested_teams: [],
        });
      if (path.endsWith("/reviews"))
        return Response.json(
          mode === "wait" || mode === "request"
            ? []
            : [
                { commit_id: sha, user: { type: "User", id: 33 }, state: "APPROVED" },
                ...(mode === "blocked"
                  ? [{ commit_id: sha, user: { type: "User", id: 44 }, state: "CHANGES_REQUESTED" }]
                  : []),
              ],
        );
      if (path.endsWith("/comments"))
        return Response.json(
          mode === "feedback"
            ? [
                {
                  commit_id: sha,
                  user: { type: "User", id: 33 },
                  path: "src/item.ts",
                  line: 4,
                  side: "RIGHT",
                  body: "check empty input",
                },
              ]
            : [],
        );
      if (path.endsWith("/check-runs"))
        return Response.json({
          total_count: 1,
          check_runs: [
            {
              app: { id: 17 },
              name: "CI",
              head_sha: sha,
              status: "completed",
              conclusion: mode === "repair" ? "failure" : "success",
            },
          ],
        });
      return f.read(url, init);
    };
    const run = () =>
      takeover({
        scope,
        pr: 9,
        comment: 55,
        readToken: "read",
        orgToken: "org",
        disabled: [],
        request,
        rules: { owners: [33], approvals: 1, reviewers: [], checks: [{ app: 17, name: "CI" }] },
        inlineFeedback: mode === "feedback",
        sync: mode === "sync",
        requestReviewers: mode === "request" ? ["peer"] : undefined,
        merge: true,
        write: async () => {
          if (mode === "revoked") f.state.role = "read";
          return "write";
        },
        repair: async (_task, authorize, goal) => {
          assert.match(goal, mode === "feedback" ? /empty input/ : /CI.*failure/);
          await authorize();
          repairs++;
          return "draft";
        },
      });
    if (["pending", "revoked", "blocked", "unprotected"].includes(mode))
      await assert.rejects(run());
    else
      assert.equal(
        (await run()).step,
        mode === "sync"
          ? "sync-requested"
          : mode === "request"
            ? "review-requested"
            : mode === "wait"
              ? "wait-owners"
              : mode === "readonly"
                ? "ready-for-human"
                : ["repair", "feedback"].includes(mode)
                  ? "repair-draft"
                  : mode === "lost"
                    ? "merged-unconfirmed-actor"
                    : "merged",
      );
    assert.equal(written, ["merge", "lost", "request", "sync"].includes(mode) ? 1 : 0);
    assert.equal(repairs, ["repair", "feedback"].includes(mode) ? 1 : 0);
  }
});

test("takeover continuation accepts a single recent unchanged command and honors cancellation", async () => {
  const { pendingTakeover } = await import("../src/takeover.ts");
  const now = Date.now();
  const created_at = new Date(now - 1000).toISOString();
  const row = {
    id: 55,
    body: `@hexybot takeover ${sha} ${base}`,
    user: person,
    created_at,
    updated_at: created_at,
  };
  assert.equal(pendingTakeover([row], sha, base, now), 55);
  for (const rows of [
    [{ ...row, user: { type: "Bot" } }],
    [{ ...row, updated_at: "changed" }],
    [row, { ...row, body: "@hexybot cancel" }],
    [row, row],
  ])
    assert.equal(pendingTakeover(rows, sha, base, now), undefined);
  assert.equal(pendingTakeover([row], sha, base, now + 49 * 3600000), undefined);
});

test("takeover alone never grants repair, merge or deployment", async () => {
  const f = fixture();
  const access = await authority(scope, "org", [], f.read);
  assert.equal(access.repair, false);
  assert.equal(access.merge, false);
  assert.equal(access.deploy, false);
});
test("team takeover requires same-org visible write team and active live membership", async () => {
  for (const mode of ["allowed", "read", "pending", "hidden", "other", "no-token"]) {
    const f = fixture();
    f.state.owner = mode === "other" ? "@other/dev" : "@org/dev";
    const request: typeof fetch = async (url, init) => {
      const path = new URL(String(url)).pathname;
      if (path === "/repos/org/project/teams")
        return Response.json([
          {
            slug: "dev",
            privacy: mode === "hidden" ? "secret" : "closed",
            permission: mode === "read" ? "pull" : "push",
          },
        ]);
      if (path === "/orgs/org/teams/dev/memberships/owner") {
        assert.equal(new Headers(init?.headers).get("authorization"), "Bearer members");
        return Response.json({ state: mode === "pending" ? "pending" : "active" });
      }
      return f.read(url, init);
    };
    const run = () =>
      authorizeTakeover(
        scope,
        9,
        55,
        "read",
        "org",
        [],
        request,
        mode === "no-token" ? "" : "members",
      );
    if (mode === "allowed") assert.equal((await run()).actor, 22);
    else await assert.rejects(run());
  }
});
test("missed takeover events use explicit small tracked lists only", async () => {
  const { recoveryTargets } = await import("../src/takeover.ts");
  const rules = { repoId: 7, tracked: [1, 2] };
  assert.deepEqual(recoveryTargets(7, rules, { repoId: 7, recover: true }), [1, 2]);
  for (const bad of [[1, 1], [0], Array.from({ length: 11 }, (_, i) => i + 1)])
    assert.throws(() =>
      recoveryTargets(7, { ...rules, tracked: bad }, { repoId: 7, recover: true }),
    );
  assert.throws(() => recoveryTargets(7, rules, { repoId: 7 }));
  assert.throws(() => recoveryTargets(9, rules, { repoId: 7, recover: true }));
});

test("owner-authorized conflict and behind repairs carry the full contribution onto the pinned base", async () => {
  const { takeover } = await import("../src/takeover.ts");
  for (const conflict of [true, false]) {
    const f = fixture();
    Object.assign(f.state.policy, { repair: true });
    const request: typeof fetch = async (url, init) => {
      const path = new URL(String(url)).pathname;
      if (path.endsWith("/pulls/9"))
        return Response.json({
          ...pull,
          draft: false,
          mergeable: !conflict,
          mergeable_state: conflict ? "dirty" : "behind",
        });
      if (path.endsWith("/files"))
        return Response.json([
          {
            filename: f.state.path,
            status: "modified",
            patch: "@@ -1 +1 @@\n-old\n+new",
            additions: 1,
            deletions: 1,
          },
        ]);
      if (path.endsWith("/reviews") || path.endsWith("/comments")) return Response.json([]);
      if (path.endsWith("/check-runs")) return Response.json({ total_count: 0, check_runs: [] });
      return f.read(url, init);
    };
    const result = await takeover({
      scope,
      pr: 9,
      comment: 55,
      readToken: "read",
      orgToken: "org",
      request,
      disabled: [],
      rules: { owners: [33], reviewers: [], approvals: 1, checks: [{ app: 17, name: "CI" }] },
      merge: false,
      write: async () => assert.fail(),
      refresh: true,
      repair: async (task, authorize, goal, refresh) => {
        assert.equal(task.base, base);
        assert.equal(refresh, true);
        assert.match(goal, /\+new/);
        await authorize();
        return "draft";
      },
    });
    assert.equal(result.step, "replacement-draft");
  }
});
