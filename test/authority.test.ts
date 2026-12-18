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
      case "/repos/org/.github/commits/main":
        return Response.json({ sha: revision });
      case "/repos/org/.github/contents/hexybot.json":
        assert.equal(search, `?ref=${revision}`);
        return file(JSON.stringify({ ownerId: 3, repositories: { "7": state.policy } }));
      case "/repos/org/project":
        return Response.json({ id: 7, owner: { id: 3 }, full_name: repo, default_branch: "main" });
      case "/repos/org/project/commits/main":
        return Response.json({ sha: base });
      case "/repos/org/project/pulls/9":
        return Response.json({ ...pull, head: { ...pull.head, sha: state.head } });
      case "/repos/org/project/pulls/9/files":
        return Response.json([
          {
            filename: state.path,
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
