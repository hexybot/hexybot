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
