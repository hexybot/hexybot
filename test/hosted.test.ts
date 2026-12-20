import assert from "node:assert/strict";
import { test } from "node:test";
import { hostedTriage } from "../src/hosted.ts";

const user = { id: 7, login: "maintainer", type: "User" };
const issue = {
  id: 13,
  number: 2,
  state: "open",
  title: "Broken totals",
  body: "The total excludes shipping",
};
const comment = {
  id: 22,
  body: "@hexybot triage",
  user,
  created_at: "now",
  updated_at: "now",
  issue_url: "https://api.github.com/repos/example/repo/issues/2",
};
const event = {
  action: "created",
  repository: { id: 8, full_name: "example/repo" },
  issue,
  comment,
  sender: user,
};
function fixture(body = comment.body) {
  const live = { ...comment, body };
  let calls = 0;
  const messages: { body: string; user: { type: string; login: string } }[] = [];
  const state = { issue, permission: "write", starts: 0, progress: false, extraPage: false };
  const run = () =>
    hostedTriage({
      appId: state.progress ? 42 : undefined,
      actor: "maintainer",
      repo: "example/repo",
      repoId: 8,
      event: { ...event, comment: live },
      eventName: "issue_comment",
      started: async (authorize) => {
        await authorize();
        state.starts++;
      },
      readToken: "read",
      write: async () => ({ token: "write", appId: undefined }),
      engine: async (system) => {
        assert.match(system, /one focused question/);
        assert.match(system, /ordinary implementation choices/);
        calls++;
        return '{"recommendation":"clarify","message":"Which shipping options are affected?"}';
      },
      request: async (input, init) => {
        const url = new URL(String(input));
        assert.equal(url.hostname, "api.github.com");
        const path = url.pathname;
        if (path.endsWith("/permission"))
          return Response.json({ permission: state.permission, user });
        if (path.endsWith("/comments/22")) return Response.json(live);
        if (path.endsWith("/issues/2")) return Response.json(state.issue);
        if (path.endsWith("/issues/2/comments")) {
          if (init?.method === "POST") {
            assert.equal(new Headers(init.headers).get("authorization"), "Bearer write");
            messages.push({
              ...JSON.parse(String(init.body)),
              user: { login: "github-actions[bot]", type: "Bot" },
            });
            throw new Error("lost response");
          }
          if (state.progress) {
            if (url.searchParams.get("page") === "2")
              return Response.json(
                messages.map((m) => ({ ...m, id: 101, performed_via_github_app: { id: 42 } })),
                state.extraPage ? { headers: { link: '<next>; rel="next"' } } : {},
              );
            const note = {
              id: 100,
              user: { type: "Bot", id: 85 },
              performed_via_github_app: { id: 42 },
              body: "<!-- hexybot-progress:triage:91:1:active -->\n\nWorking",
            };
            return Response.json(
              [
                ...Array.from({ length: 99 }, (_, i) => ({ id: i + 1, body: "Comment", user })),
                note,
              ],
              messages.length ? { headers: { link: '<next>; rel="next"' } } : {},
            );
          }
          return Response.json(messages);
        }
        throw new Error("unexpected endpoint");
      },
    });
  return { run, messages, state, calls: () => calls };
}
test("hosted triage publishes once, reconciles a lost response and skips duplicate inference", async () => {
  const f = fixture();
  await f.run();
  await f.run();
  assert.equal(f.calls(), 1);
  assert.equal(f.state.starts, 1);
  assert.equal(f.messages.length, 1);
  assert.match(
    f.messages[0]?.body ?? "",
    /^> \[!IMPORTANT\]\n> \*\*One detail would help\*\*\n>\n> Which shipping options/,
  );
  assert.match(f.messages[0]?.body ?? "", /issue description.*@hexybot triage/i);
});
test("hosted triage rejects read-only requesters and changed issue content before inference", async () => {
  const f = fixture();
  f.state.permission = "read";
  await assert.rejects(f.run());
  f.state.permission = "write";
  f.state.issue = { ...issue, body: "edited" };
  await assert.rejects(f.run());
  assert.equal(f.calls(), 0);
  assert.equal(f.state.starts, 0);
  assert.equal(f.messages.length, 0);
});

test("issue triage checks the peer's command, identity, live comment and self ID", async () => {
  const bot = { id: 72, login: "peer[bot]", type: "Bot" };
  const current = { ...comment, user: bot };
  const received = { ...event, sender: bot, comment: current };
  const messages: unknown[] = [];
  let calls = 0;
  let live = current;
  const input = {
    actor: bot.login,
    repo: "example/repo",
    repoId: 8,
    eventName: "issue_comment",
    event: received,
    readToken: "read",
    peer: { self: 91, allowed: [72] },
    write: async () => ({ token: "write" }),
    engine: async () => {
      calls++;
      return JSON.stringify({ recommendation: "accept", message: "Ready for review." });
    },
    request: async (url: string | URL | Request, init?: RequestInit) => {
      const path = new URL(String(url)).pathname;
      if (path.endsWith(`/comments/${live.id}`)) return Response.json(live);
      if (path.endsWith("/issues/2")) return Response.json(issue);
      assert.ok(path.endsWith("/issues/2/comments"));
      if (init?.method === "POST") {
        messages.push({
          user: { type: "Bot", login: "github-actions[bot]" },
          ...JSON.parse(String(init.body)),
        });
        return Response.json({ id: 1 }, { status: 201 });
      }
      return Response.json(messages);
    },
  };
  await assert.rejects(hostedTriage({ ...input, peer: undefined }));
  await assert.rejects(hostedTriage({ ...input, peer: { self: 72, allowed: [72] } }));
  await assert.rejects(hostedTriage({ ...input, event: { ...received, sender: user } }));
  for (const body of ["@hexybot handle", "@hexybot approve", "quoted @hexybot triage"]) {
    live = { ...current, body };
    await assert.rejects(hostedTriage({ ...input, event: { ...received, comment: live } }));
  }
  live = { ...current, user: { ...bot, type: "User" } };
  await assert.rejects(hostedTriage(input));
  assert.equal(calls, 0);
  live = current;
  await hostedTriage(input);
  await hostedTriage(input);
  live = { ...current, id: 23 };
  await hostedTriage({ ...input, event: { ...received, comment: live } });
  assert.equal(calls, 1);
  assert.equal(messages.length, 1);
});

test("hosted triage refuses to publish guidance after the default branch moves", async () => {
  const base = "a".repeat(40),
    tree = "b".repeat(40),
    directory = "c".repeat(40),
    blob = "d".repeat(40);
  const bytes = Buffer.from(
    JSON.stringify({ compliance: { enabled: true, frameworks: ["GDPR"] } }),
  );
  let head = base;
  let called = false;
  let wrote = false;
  await assert.rejects(
    hostedTriage({
      compliance: true,
      actor: "maintainer",
      repo: "example/repo",
      repoId: 8,
      event,
      eventName: "issue_comment",
      readToken: "read",
      write: async () => {
        wrote = true;
        return { token: "write" };
      },
      engine: async (system) => {
        assert.match(system, /GDPR/);
        called = true;
        head = "e".repeat(40);
        return '{"recommendation":"clarify","message":"Which shipping options are affected?"}';
      },
      request: async (input) => {
        const path = new URL(String(input)).pathname.replace("/repos/example/repo", "");
        if (path.endsWith("/permission")) return Response.json({ permission: "write", user });
        if (path === "/issues/comments/22") return Response.json(comment);
        if (path === "/issues/2") return Response.json(issue);
        if (path === "/issues/2/comments") return Response.json([]);
        if (path === "")
          return Response.json({ id: 8, full_name: "example/repo", default_branch: "main" });
        if (path === "/commits/main") return Response.json({ sha: head });
        if (path === `/git/commits/${base}`)
          return Response.json({ sha: base, tree: { sha: tree } });
        if (path === `/git/trees/${tree}`)
          return Response.json({
            sha: tree,
            truncated: false,
            tree: [{ path: ".hexybot", mode: "040000", type: "tree", sha: directory }],
          });
        if (path === `/git/trees/${directory}`)
          return Response.json({
            sha: directory,
            truncated: false,
            tree: [
              { path: "config.json", mode: "100644", type: "blob", sha: blob, size: bytes.length },
            ],
          });
        if (path === `/git/blobs/${blob}`)
          return Response.json({
            sha: blob,
            encoding: "base64",
            content: bytes.toString("base64"),
            size: bytes.length,
          });
        throw new Error("Unexpected request");
      },
    }),
  );
  assert.equal(called, true);
  assert.equal(wrote, false);
});

test("human issue triage authorizes each exact live command independently of PR reviews", async () => {
  for (const prefix of ["/hexbot", "@hexbot", "/hexybot", "@hexybot"]) {
    const f = fixture(`${prefix} triage`);
    await f.run();
    assert.equal(f.messages.length, 1);
  }
});

test("triage finds its receipt beyond a progress note and refuses an incomplete list", async () => {
  const f = fixture();
  f.state.progress = true;
  await f.run();
  await f.run();
  assert.equal(f.messages.length, 1);
  assert.equal(f.calls(), 1);
  f.state.extraPage = true;
  await assert.rejects(f.run());
  assert.equal(f.calls(), 1);
});
