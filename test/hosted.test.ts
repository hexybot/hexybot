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
function fixture() {
  let calls = 0;
  const messages: { body: string; user: { type: string; login: string } }[] = [];
  const state = { issue, permission: "write" };
  const run = () =>
    hostedTriage({
      actor: "maintainer",
      repo: "example/repo",
      repoId: 8,
      event,
      eventName: "issue_comment",
      readToken: "read",
      write: async () => ({ token: "write", appId: undefined }),
      engine: async (system) => {
        assert.match(system, /one focused question/);
        calls++;
        return '{"recommendation":"clarify","message":"Which shipping options are affected?"}';
      },
      request: async (input, init) => {
        const url = new URL(String(input));
        assert.equal(url.hostname, "api.github.com");
        const path = url.pathname;
        if (path.endsWith("/permission"))
          return Response.json({ permission: state.permission, user });
        if (path.endsWith("/comments/22")) return Response.json(comment);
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
  assert.equal(f.messages.length, 1);
  assert.match(f.messages[0]?.body ?? "", /Which shipping options/);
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
