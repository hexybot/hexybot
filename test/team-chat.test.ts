import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { digest } from "../src/core.ts";
import { chatAccepted, teamChat } from "../src/team-chat.ts";

for (const provider of ["slack", "mattermost"] as const)
  test(`${provider} scopes a thread, recovers after lost create, and reports changes`, async () => {
    const db = new DatabaseSync(":memory:");
    const config = {
      provider,
      workspace: "T1",
      channel: "C1",
      bot: "B1",
      ...(provider === "mattermost" ? { origin: "https://chat.test" } : { app: "A1" }),
      members: { U1: "owner", U2: "qa", U3: "designer", U4: "graphics", U5: "developer" },
      contacts: { graphics: "U4", developer: "U5", designer: "U4" },
      linear: { organization: "org", team: "team", project: "project", create: true },
    };
    const env = { CHAT_SIGNING: "signing", CHAT_TOKEN: "api", CHAT_LINEAR: "linear" };
    let issue: Record<string, unknown> | undefined,
      creates = 0,
      state = "backlog",
      number = 0;
    let scopeHash = "";
    const replies: string[] = [];
    const posts = new Map<string, object>();
    const request: typeof fetch = async (url, init) => {
      const path = new URL(String(url)).pathname;
      assert.equal(init?.redirect, "error");
      if (path === "/api/v4/users/U5")
        return Response.json({ id: "U5", username: "engineer", delete_at: 0 });
      if (path === "/api/v4/users/U4")
        return Response.json({ id: "U4", username: "artist", delete_at: 0 });
      if (path.startsWith("/api/v4/posts/"))
        return Response.json(posts.get(path.split("/").at(-1) ?? "") ?? {});
      const body = JSON.parse(String(init?.body));
      if (path === "/graphql") {
        const result = { ...issue, state: { type: state } };
        const team = { id: "team", visibility: "private" };
        const data = {
          organization: { id: "org" },
          team,
          project: { id: "project" },
          issues: { nodes: issue ? [result] : [], pageInfo: { hasNextPage: false } },
        };
        if (body.query.includes("issueCreate")) {
          creates++;
          const input = body.variables.input;
          scopeHash = digest([input.title, input.description]);
          assert.equal(input.projectId, "project");
          assert.match(input.description, /Account is visible/);
          assert.match(input.description, /designer.*transparent/);
          assert.equal(input.labelIds, undefined);
          issue = { id: input.id, identifier: "DEV-42", team, project: { id: "project" } };
          throw Error("lost response");
        }
        return Response.json({ data });
      }
      assert.equal(path, provider === "slack" ? "/api/chat.postMessage" : "/api/v4/posts");
      assert.equal(body.thread_ts ?? body.root_id, provider === "slack" ? "123.000001" : "p1");
      replies.push(body.text ?? body.message);
      return Response.json({
        ok: true,
        channel: "C1",
        channel_id: "C1",
        id: "reply",
        ts: "124.000000",
      });
    };
    let requested: string | undefined;
    const start = () =>
      teamChat(db, config, env, request, (ticket) => {
        assert.equal(ticket.issue, issue?.id);
        assert.equal(ticket.scopeHash, scopeHash);
        return requested;
      });
    let chat = start();
    function event(command: string, user = "U1", channel = "C1") {
      number++;
      const ts = `123.${String(number).padStart(6, "0")}`,
        post = `p${number}`;
      const text = `hexy ${command}`;
      posts.set(post, {
        id: post,
        channel_id: channel,
        user_id: user,
        message: text,
        root_id: number === 1 ? "" : "p1",
        delete_at: 0,
      });
      const raw = JSON.stringify(
        provider === "slack"
          ? {
              type: "event_callback",
              api_app_id: "A1",
              event_id: `E${number}`,
              team_id: "T1",
              event: { type: "message", channel, user, text, ts, thread_ts: "123.000001" },
            }
          : {
              team_id: "T1",
              channel_id: channel,
              user_id: user,
              token: "signing",
              post_id: post,
              text,
            },
      );
      const stamp = String(Math.floor(Date.now() / 1000));
      const headers = {
        "x-slack-request-timestamp": stamp,
        "x-slack-signature": `v0=${createHmac("sha256", "signing").update(`v0:${stamp}:${raw}`).digest("hex")}`,
      };
      return () => chat.receive(raw, headers);
    }
    const first = event("scope Fix profile");
    first();
    first();
    await chat.drain();
    assert.equal(replies.length, 1);
    assert.throws(() => chat.receive("{}", {}));
    assert.throws(event("create", "U1", "C2"));
    assert.throws(event("create", "stranger"));
    event("criterion Account is visible", "U2")();
    await chat.drain();
    event("create", "U3")();
    await chat.drain();
    assert.equal(creates, 0);
    event("create", "U3")();
    chat = teamChat(db, { ...config, members: { ...config.members, U3: "manager" } }, env, request);
    await chat.drain();
    assert.equal(creates, 0);
    chat = start();
    event("assign designer")();
    await chat.drain();
    assert.doesNotMatch(replies.at(-1) ?? "", /@/);
    event("assign graphics")();
    await chat.drain();
    assert.match(replies.at(-1) ?? "", /graphics/);
    assert.ok(replies.at(-1)?.includes(provider === "slack" ? "<@U4>" : "@artist"));
    event("note New transparent artwork", "U3")();
    await chat.drain();
    event("plan")();
    await chat.drain();
    assert.match(replies.at(-1) ?? "", /Account is visible/);
    const create = event("create");
    create();
    await chat.drain();
    assert.equal(creates, 1);
    chat = start();
    create();
    await chat.drain();
    assert.equal(creates, 1);
    assert.match(replies.at(-1) ?? "", /DEV-42/);
    requested = "d".repeat(40);
    await chat.poll();
    assert.match(replies.at(-1) ?? "", /QA requested.*dddd/);
    const asked = replies.length;
    await chat.poll();
    assert.equal(replies.length, asked);
    state = "completed";
    await chat.poll();
    assert.match(replies.at(-1) ?? "", /completed/i);
    const count = replies.length;
    await chat.poll();
    assert.equal(replies.length, count);
    event("status")();
    await chat.drain();
    assert.match(replies.at(-1) ?? "", /DEV-42/);
    const build = "a".repeat(40);
    event(`build ${build}`)();
    await chat.drain();
    event(`pass 1 ${"b".repeat(40)}`, "U2")();
    await chat.drain();
    assert.match(replies.at(-1) ?? "", /current build/);
    event(`pass 1 ${build}`, "U1")();
    await chat.drain();
    assert.match(replies.at(-1) ?? "", /Unavailable/);
    event(`pass 1 ${build}`, "U2")();
    await chat.drain();
    assert.match(replies.at(-1) ?? "", /QA passed/);
    const ticket = {
      organization: "org",
      team: "team",
      project: "project",
      issue: String(issue?.id),
      build,
      scopeHash,
    };
    assert.ok(chatAccepted(db, config, ticket));
    db.exec(
      `INSERT INTO team_threads(tenant,root,data) SELECT tenant,'observer',json_set(data,'$.criteria',json('[]')) FROM team_threads`,
    );
    assert.ok(chatAccepted(db, config, ticket));
    db.exec("DELETE FROM team_threads WHERE root='observer'");
    for (const change of [
      { build: "b".repeat(40) },
      { scopeHash: "wrong" },
      { organization: "other" },
      { team: "other" },
      { project: "other" },
      { issue: "other" },
    ])
      assert.equal(chatAccepted(db, config, { ...ticket, ...change }), false);
    assert.equal(chatAccepted(db, { ...config, channel: "C2" }, ticket), false);
    assert.equal(chatAccepted(db, { ...config, members: { U2: "developer" } }, ticket), false);
    event(`fail 1 ${build}`, "U2")();
    assert.equal(chatAccepted(db, config, ticket), false);
    await chat.drain();
    assert.match(replies.at(-1) ?? "", /QA failed/);
    assert.ok(replies.at(-1)?.includes(provider === "slack" ? "<@U5>" : "@engineer"));
    assert.equal(chatAccepted(db, config, ticket), false);
    event(`pass 1 ${build}`, "U2")();
    await chat.drain();
    assert.match(replies.at(-1) ?? "", /new build/);
    event(`build ${"c".repeat(40)}`)();
    await chat.drain();
    assert.match(replies.at(-1) ?? "", /0\/1/);
    event(`build ${build}`)();
    await chat.drain();
    assert.match(replies.at(-1) ?? "", /failed retest/);
    event("pause")();
    await chat.drain();
    state = "started";
    const paused = replies.length;
    await chat.poll();
    assert.equal(replies.length, paused);
    event("resume")();
    await chat.drain();
    await chat.poll();
    assert.match(replies.at(-1) ?? "", /started/);
    db.close();
  });

test("Slack accepts signed challenges and rejects stale, tampered or shared requests", () => {
  const db = new DatabaseSync(":memory:");
  const chat = teamChat(
    db,
    {
      provider: "slack",
      workspace: "T",
      app: "A",
      channel: "C",
      bot: "B",
      members: { U: "owner" },
      linear: { organization: "org", team: "team", project: "project" },
    },
    { CHAT_SIGNING: "signing", CHAT_TOKEN: "api", CHAT_LINEAR: "linear" },
    async () => {
      throw Error("unexpected request");
    },
  );
  function sign(body: string, age = 0) {
    const stamp = String(Math.floor(Date.now() / 1000) - age);
    return {
      "x-slack-request-timestamp": stamp,
      "x-slack-signature": `v0=${createHmac("sha256", "signing").update(`v0:${stamp}:${body}`).digest("hex")}`,
    };
  }
  const body = JSON.stringify({ type: "url_verification", challenge: "example" });
  assert.deepEqual(chat.receive(body, sign(body)), { challenge: "example" });
  assert.throws(() => chat.receive(body, sign(body, 310)));
  assert.throws(() => chat.receive(`${body} `, sign(body)));
  const shared = JSON.stringify({
    type: "event_callback",
    team_id: "T",
    api_app_id: "A",
    is_ext_shared_channel: true,
    event: { type: "message", channel: "C", user: "U", text: "hexy scope fix", ts: "123.000001" },
  });
  assert.throws(() => chat.receive(shared, sign(shared)));
  db.close();
});

test("Mattermost rejects wrong tokens and never acts on a mismatched source post", async () => {
  const db = new DatabaseSync(":memory:");
  const requests: string[] = [];
  const chat = teamChat(
    db,
    {
      provider: "mattermost",
      origin: "https://chat.test",
      workspace: "T",
      channel: "C",
      bot: "B",
      members: { U: "owner" },
      linear: { organization: "org", team: "team", project: "project" },
    },
    { CHAT_SIGNING: "signing", CHAT_TOKEN: "api", CHAT_LINEAR: "linear" },
    async (url) => {
      requests.push(String(url));
      return Response.json({
        id: "post",
        user_id: "different",
        channel_id: "C",
        message: "hexy scope Fix",
        delete_at: 0,
      });
    },
  );
  const data = new URLSearchParams({
    team_id: "T",
    channel_id: "C",
    user_id: "U",
    post_id: "post",
    text: "hexy scope Fix",
    token: "wrong",
  });
  assert.throws(() => chat.receive(data.toString(), {}));
  data.set("token", "signing");
  chat.receive(data.toString(), {});
  await chat.drain();
  assert.deepEqual(requests, ["https://chat.test/api/v4/posts/post"]);
  assert.equal(db.prepare("SELECT count(*) AS n FROM team_threads").get()?.n, 0);
  db.close();
});
