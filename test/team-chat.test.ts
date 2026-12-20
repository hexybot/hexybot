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
    assert.deepEqual(event("create", "U1", "C2")(), {});
    assert.deepEqual(event("create", "stranger")(), {});
    assert.equal(
      db.prepare("SELECT count(*) AS n FROM team_events WHERE payload IS NOT NULL").get()?.n,
      0,
    );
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

test("Mattermost deleted or edited source post cancels cleanly without wedging channel QA gate", async () => {
  const db = new DatabaseSync(":memory:");
  const config = {
    provider: "mattermost" as const,
    origin: "https://chat.test",
    workspace: "T1",
    channel: "C1",
    bot: "B1",
    members: { U1: "owner", U2: "qa", U5: "developer" } as const,
    linear: { organization: "org", team: "team", project: "project", create: true },
  };
  const env = { CHAT_SIGNING: "signing", CHAT_TOKEN: "api", CHAT_LINEAR: "linear" };
  let issue: Record<string, unknown> | undefined;
  let scopeHash = "";
  const posts = new Map<string, Record<string, unknown>>();
  const chat = teamChat(db, config, env, async (url, init) => {
    const path = new URL(String(url)).pathname;
    if (path.startsWith("/api/v4/posts/")) {
      const id = path.split("/").at(-1) ?? "";
      return Response.json(posts.get(id) ?? {});
    }
    const body = JSON.parse(String(init?.body));
    if (path === "/graphql") {
      const team = { id: "team", visibility: "private" };
      if (body.query.includes("issueCreate")) {
        const input = body.variables.input;
        scopeHash = digest([input.title, input.description]);
        issue = {
          id: input.id,
          identifier: "DEV-99",
          url: "https://linear.app/org/issue/DEV-99",
          title: input.title,
          description: input.description,
          team,
          project: { id: "project" },
          state: { name: "Backlog", type: "backlog" },
        };
        return Response.json({ data: { issueCreate: { success: true, issue } } });
      }
      return Response.json({
        data: {
          organization: { id: "org" },
          team,
          project: { id: "project" },
          issues: { nodes: issue ? [issue] : [], pageInfo: { hasNextPage: false } },
        },
      });
    }
    return Response.json({ id: "reply", channel_id: "C1" });
  });
  let seq = 0;
  const send = (text: string, user = "U1", opts?: { deleted?: boolean; edited?: string }) => {
    seq++;
    const post = `p${seq}`;
    posts.set(post, {
      id: post,
      channel_id: "C1",
      user_id: user,
      message: opts?.edited ?? text,
      root_id: seq === 1 ? "" : "p1",
      delete_at: opts?.deleted ? 1700000000 : 0,
    });
    chat.receive(
      JSON.stringify({
        team_id: "T1",
        channel_id: "C1",
        user_id: user,
        token: "signing",
        post_id: post,
        text,
      }),
      {},
    );
  };
  const sha = "a".repeat(40);
  send("hexy scope Fix header");
  await chat.drain();
  send("hexy criterion Header renders");
  await chat.drain();
  send("hexy create");
  await chat.drain();
  send(`hexy build ${sha}`, "U5");
  await chat.drain();
  send(`hexy pass 1 ${sha}`, "U2");
  await chat.drain();
  // User sends a command then deletes it before drain
  send("hexy status", "U1", { deleted: true });
  await chat.drain();
  // Must cancel cleanly (not stay pending with payload IS NOT NULL and wedge chatAccepted)
  assert.equal(
    chatAccepted(db, config, {
      organization: "org",
      team: "team",
      project: "project",
      issue: String(issue?.id),
      build: sha,
      scopeHash,
    }),
    true,
  );
  db.close();
});

test("Slack accepts multiline commands, file_share attachments, and flexible bot mentions", async () => {
  const db = new DatabaseSync(":memory:");
  const config = {
    provider: "slack" as const,
    workspace: "T1",
    app: "A1",
    channel: "C1",
    bot: "U100",
    members: { U1: "owner", U2: "qa" } as const,
    linear: { organization: "org", team: "team", project: "project", create: false },
  };
  const env = { CHAT_SIGNING: "signing", CHAT_TOKEN: "api", CHAT_LINEAR: "linear" };
  const replies: string[] = [];
  const chat = teamChat(db, config, env, async (url, init) => {
    const path = new URL(String(url)).pathname;
    if (path === "/api/chat.postMessage") {
      const body = JSON.parse(String(init?.body));
      replies.push(body.text);
      return Response.json({ ok: true, channel: "C1", ts: "125.000000" });
    }
    throw Error(`unexpected ${path}`);
  });
  let n = 0;
  const push = (event: Record<string, unknown>) => {
    n++;
    const raw = JSON.stringify({
      type: "event_callback",
      api_app_id: "A1",
      event_id: `E${n}`,
      team_id: "T1",
      event: {
        channel: "C1",
        ts: `123.${String(n).padStart(6, "0")}`,
        thread_ts: "123.000001",
        ...event,
      },
    });
    const stamp = String(Math.floor(Date.now() / 1000));
    const sig = `v0=${createHmac("sha256", "signing").update(`v0:${stamp}:${raw}`).digest("hex")}`;
    return chat.receive(raw, { "x-slack-request-timestamp": stamp, "x-slack-signature": sig });
  };
  // Flexible mention with display name + colon
  push({
    type: "app_mention",
    user: "U1",
    text: "  <@U100|hexybot>: scope Fix modal\nwith details",
  });
  await chat.drain();
  assert.match(replies.at(-1) ?? "", /Draft started/);
  // file_share subtype with screenshot attachment + multiline criterion
  push({
    type: "message",
    subtype: "file_share",
    user: "U2",
    text: "<@U100> criterion Modal closes cleanly\ton Escape",
    files: [
      { id: "F1", name: "bug.png", mimetype: "image/png", permalink: "https://files.slack.com/F1" },
      {
        id: "F2",
        name: "spoof.png",
        mimetype: "image/png",
        permalink: "https://evilslack.com/F2",
      },
    ],
  });
  await chat.drain();
  assert.match(replies.at(-1) ?? "", /1 criteria/);
  const saved = JSON.parse(
    String(db.prepare("SELECT data FROM team_threads LIMIT 1").get()?.data),
  ) as { attachments?: { id: string; url?: string }[] };
  assert.equal(saved.attachments?.find((a) => a.id === "F1")?.url, "https://files.slack.com/F1");
  assert.equal(saved.attachments?.find((a) => a.id === "F2")?.url, undefined);
  // Unmapped user with valid signature returns {} (HTTP 200) without enqueuing
  assert.deepEqual(push({ type: "message", user: "U999", text: "hexy status" }), {});
  assert.equal(
    db.prepare("SELECT count(*) AS n FROM team_events WHERE payload IS NOT NULL").get()?.n,
    0,
  );
  db.close();
});
