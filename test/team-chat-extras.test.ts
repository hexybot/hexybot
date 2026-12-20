import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHmac } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { digest } from "../src/core.ts";
import { chatAccepted, teamChat, teamChatHub } from "../src/team-chat.ts";
import { startTeamChatServer } from "../src/team-chat-server.ts";
import { createGitHubPRInspector } from "../src/team-github.ts";

function signSlack(body: string, secret = "signing", nowMs = Date.now()) {
  const stamp = String(Math.floor(nowMs / 1000));
  return {
    "x-slack-request-timestamp": stamp,
    "x-slack-signature": `v0=${createHmac("sha256", secret).update(`v0:${stamp}:${body}`).digest("hex")}`,
  };
}

test("It's a Plan tracker desk supports create, attach, edit, authorize, QA comments, and chatAccepted", async () => {
  const db = new DatabaseSync(":memory:");
  const config = {
    provider: "slack" as const,
    app: "A1",
    workspace: "T1",
    channel: "C1",
    bot: "B1",
    members: { U1: "owner", U2: "qa", U5: "developer" } as const,
    plan: {
      endpoint: "https://plan.example.test",
      tenant: "eng",
      project: "42",
      defaultColumn: "1",
      create: true,
      authorize: true,
      executeLabel: "9",
      commentSync: true,
    },
  };
  const env = { CHAT_SIGNING: "signing", CHAT_TOKEN: "tok", CHAT_PLAN: "plan-secret" };
  let planIssue: Record<string, unknown> | undefined;
  let lastScopeHash = "";
  const comments: string[] = [];
  const replies: string[] = [];

  const request: typeof fetch = async (url, init) => {
    const parsed = new URL(String(url));
    if (parsed.origin === "https://plan.example.test") {
      assert.equal(new Headers(init?.headers).get("x-api-key"), "plan-secret");
      if (parsed.pathname === "/projects/eng") {
        return Response.json({
          project: { id: 42 },
          columns: [
            { id: 1, name: "Backlog", stateType: "backlog" },
            { id: 2, name: "Ready for QA", stateType: "started" },
          ],
        });
      }
      if (parsed.pathname === "/projects/eng/issues" && (!init?.method || init.method === "GET")) {
        return Response.json(planIssue ? [planIssue] : []);
      }
      if (parsed.pathname === "/projects/eng/issues" && init?.method === "POST") {
        const body = JSON.parse(String(init.body));
        lastScopeHash = digest([body.title, body.description]);
        planIssue = {
          id: 501,
          projectId: 42,
          sequenceNumber: 17,
          title: body.title,
          description: body.description,
          columnId: body.columnId ?? 1,
          labelIds: [3],
          shareToken: null,
        };
        return Response.json(planIssue);
      }
      if (parsed.pathname === "/issues/501" && (!init?.method || init.method === "GET")) {
        return Response.json(planIssue ?? {});
      }
      if (parsed.pathname === "/issues/501" && init?.method === "PATCH") {
        const body = JSON.parse(String(init.body));
        planIssue = { ...planIssue, ...body };
        lastScopeHash = digest([
          String(planIssue?.title ?? ""),
          String(planIssue?.description ?? ""),
        ]);
        return Response.json(planIssue);
      }
      if (parsed.pathname === "/issues/501/comments" && init?.method === "POST") {
        const body = JSON.parse(String(init.body));
        comments.push(body.body);
        return Response.json({ id: "c1" });
      }
      throw Error(`unexpected plan path ${parsed.pathname} ${init?.method}`);
    }
    if (parsed.pathname === "/api/chat.postMessage") {
      const body = JSON.parse(String(init?.body));
      replies.push(body.text);
      return Response.json({ ok: true, channel: "C1", ts: "125.000001" });
    }
    throw Error(`unexpected ${url}`);
  };

  // Reject configs specifying both linear and plan (or neither)
  assert.throws(() =>
    teamChat(
      db,
      {
        ...config,
        linear: { organization: "org", team: "team", project: "project", create: false },
      },
      env,
      request,
    ),
  );

  const chat = teamChat(db, config, env, request);
  let n = 0;
  const send = (text: string, user = "U1", root = "123.000001") => {
    n++;
    const raw = JSON.stringify({
      type: "event_callback",
      api_app_id: "A1",
      team_id: "T1",
      event: {
        type: "message",
        channel: "C1",
        user,
        text,
        ts: `${root.split(".")[0]}.${String(n).padStart(6, "0")}`,
        thread_ts: root,
      },
    });
    chat.receive(raw, signSlack(raw));
  };

  const sha = "d".repeat(40);
  send("hexy scope Plan board fix");
  send("hexy criterion Plan item renders");
  send("hexy create");
  send("hexy authorize");
  send(`hexy build 410 ${sha}`, "U5");
  send("hexy pass 1 410", "U2");
  await chat.drain();

  assert.match(replies.join("\n"), /ENG-17/);
  assert.match(replies.join("\n"), /Plan Backlog/);
  assert.deepEqual(planIssue?.labelIds, [3, 9]);
  assert.match(comments[0] ?? "", /QA accepted all 1 criteria on build 410/);

  assert.equal(
    chatAccepted(db, config, {
      organization: "https://plan.example.test",
      team: "eng",
      project: "42",
      issue: "501",
      build: sha,
      scopeHash: lastScopeHash,
    }),
    true,
  );

  // Attach in a second thread by Plan URL, valid slug ENG-17, and reject foreign slug OTHER-17
  send("hexy attach https://plan.example.test/issues/501", "U1", "200.000001");
  await chat.drain();
  assert.match(replies.at(-1) ?? "", /ENG-17.*0\/1 criteria/);
  send("hexy attach OTHER-17", "U1", "201.000001");
  await chat.drain();
  assert.match(replies.at(-1) ?? "", /No matching issue/);
  send("hexy attach ENG-17", "U1", "202.000001");
  await chat.drain();
  assert.match(replies.at(-1) ?? "", /ENG-17.*0\/1 criteria/);
  db.close();
});

test("GitHub PR inspector paginates check runs and counts only latest changes-requested per reviewer", async () => {
  const inspect = createGitHubPRInspector("gh-token", async (url, init) => {
    assert.equal(new Headers(init?.headers).get("authorization"), "Bearer gh-token");
    const parsed = new URL(String(url));
    const path = parsed.pathname;
    if (path === "/repos/org/app/pulls/42") {
      return Response.json({
        state: "open",
        merged_at: null,
        head: { sha: "a".repeat(40) },
      });
    }
    if (path === `/repos/org/app/commits/${"a".repeat(40)}/check-runs`) {
      const page = Number(parsed.searchParams.get("page") ?? "1");
      if (page === 1) {
        return Response.json({
          total_count: 101,
          check_runs: Array.from({ length: 100 }, () => ({
            status: "completed",
            conclusion: "success",
          })),
        });
      }
      return Response.json({
        total_count: 101,
        check_runs: [{ status: "completed", conclusion: "failure" }],
      });
    }
    if (path === "/repos/org/app/pulls/42/reviews") {
      return Response.json([
        { user: { id: 1 }, state: "CHANGES_REQUESTED" },
        { user: { id: 1 }, state: "APPROVED" },
        { user: { id: 2 }, state: "CHANGES_REQUESTED" },
        { user: { id: 3 }, state: "COMMENTED" },
      ]);
    }
    throw Error(`unexpected ${path}`);
  });
  const res = await inspect("https://github.com/org/app/pull/42");
  assert.deepEqual(res, { state: "open", checks: "failed", reviewFindings: 1 });
  assert.equal(await inspect("https://evil.example/org/app/pull/42"), undefined);
});

test("Slack App Home, emoji reactions (Slack & Mattermost), scheduled digests, and cross-provider QA dedup", async () => {
  const db = new DatabaseSync(":memory:");
  const clock = Date.UTC(2026, 11, 21, 9, 0, 0); // Monday 09:00 UTC
  const hubConfig = {
    channels: [
      {
        provider: "slack" as const,
        app: "A1",
        workspace: "T1",
        channel: "C1",
        bot: "B1",
        reactions: true,
        scheduledDigest: { hourUtc: 9, daysOfWeek: [1] },
        signingEnv: "S_SIGN",
        tokenEnv: "S_TOK",
        members: { U1: "owner", U2: "qa" } as const,
        contacts: { qa: "U2" } as const,
        linear: { organization: "org", team: "team", project: "project", create: false },
      },
      {
        provider: "mattermost" as const,
        origin: "https://chat.test",
        workspace: "M1",
        channel: "MC1",
        bot: "MB1",
        reactions: true,
        signingEnv: "M_SIGN",
        tokenEnv: "M_TOK",
        members: { MU1: "owner", MU2: "qa" } as const,
        contacts: { qa: "MU2" } as const,
        linear: { organization: "org", team: "team", project: "project", create: false },
      },
    ],
  };
  const env = {
    S_SIGN: "s-sign",
    S_TOK: "s-tok",
    M_SIGN: "m-sign",
    M_TOK: "m-tok",
    CHAT_LINEAR: "lin",
  };
  const issueId = "33333333-3333-4333-8333-333333333333";
  const issueDesc = "Acceptance criteria\n1. Shared fix works";
  const scopeHash = digest(["Shared bug", issueDesc]);
  const apiCalls: { path: string; method: string; body?: Record<string, unknown> }[] = [];
  const mmPosts = new Map<string, Record<string, unknown>>();

  const request: typeof fetch = async (url, init) => {
    const path = new URL(String(url)).pathname;
    const method = init?.method ?? "GET";
    const body = init?.body
      ? (JSON.parse(String(init.body)) as Record<string, unknown>)
      : undefined;
    apiCalls.push({ path, method, body });
    if (path.startsWith("/api/v4/posts/")) {
      return Response.json(mmPosts.get(path.split("/").at(-1) ?? "") ?? {});
    }
    if (path === "/api/v4/users/MU2") {
      return Response.json({ id: "MU2", username: "qa_mm", delete_at: 0 });
    }
    if (path === "/graphql") {
      const team = { id: "team", visibility: "private" };
      return Response.json({
        data: {
          organization: { id: "org" },
          team,
          project: { id: "project" },
          issues: {
            nodes: [
              {
                id: issueId,
                identifier: "DEV-333",
                title: "Shared bug",
                description: issueDesc,
                team,
                project: { id: "project" },
                state: { name: "In Progress", type: "started" },
              },
            ],
            pageInfo: { hasNextPage: false },
          },
        },
      });
    }
    if (path === "/api/views.publish" || path.startsWith("/api/reactions.")) {
      return Response.json({ ok: true });
    }
    if (path === "/api/chat.postMessage") {
      return Response.json({ ok: true, channel: "C1", ts: "125.000001" });
    }
    if (path === "/api/v4/posts") {
      return Response.json({ id: "mm-reply", channel_id: "MC1" });
    }
    if (path === "/api/v4/reactions" || path.includes("/reactions/")) {
      return Response.json({ status: "OK" });
    }
    throw Error(`unexpected ${path}`);
  };

  const qaSha = "f".repeat(40);
  const hub = teamChatHub(
    db,
    hubConfig,
    env,
    request,
    (ticket) => (ticket.issue === issueId && ticket.scopeHash === scopeHash ? qaSha : undefined),
    { now: () => clock },
  );

  // Attach same Linear issue on BOTH Slack and Mattermost
  const slackAttach = JSON.stringify({
    type: "event_callback",
    api_app_id: "A1",
    team_id: "T1",
    event: {
      type: "message",
      channel: "C1",
      user: "U1",
      text: "hexy attach DEV-333",
      ts: "100.000001",
    },
  });
  hub.receive("slack", slackAttach, signSlack(slackAttach, "s-sign", clock));

  mmPosts.set("mp1", {
    id: "mp1",
    channel_id: "MC1",
    user_id: "MU1",
    message: "hexy attach DEV-333",
    root_id: "",
    delete_at: 0,
  });
  hub.receive(
    "mattermost",
    JSON.stringify({
      team_id: "M1",
      channel_id: "MC1",
      user_id: "MU1",
      token: "m-sign",
      post_id: "mp1",
      text: "hexy attach DEV-333",
    }),
    {},
  );
  await hub.drain();

  // Verify reactions fired on both Slack and Mattermost
  assert.ok(apiCalls.some((c) => c.path === "/api/reactions.add" && c.body?.name === "eyes"));
  assert.ok(apiCalls.some((c) => c.path === "/api/reactions.remove" && c.body?.name === "eyes"));
  assert.ok(
    apiCalls.some((c) => c.path === "/api/reactions.add" && c.body?.name === "white_check_mark"),
  );
  assert.ok(apiCalls.some((c) => c.path === "/api/v4/reactions" && c.body?.emoji_name === "eyes"));
  assert.ok(
    apiCalls.some(
      (c) => c.path === "/api/v4/reactions" && c.body?.emoji_name === "white_check_mark",
    ),
  );
  assert.ok(
    apiCalls.some(
      (c) => c.path === "/api/v4/users/MB1/posts/mp1/reactions/eyes" && c.method === "DELETE",
    ),
  );

  // Mattermost reply shows Linked threads: 1
  const mmReply = apiCalls.find((c) => c.path === "/api/v4/posts" && c.method === "POST");
  assert.match(String(mmReply?.body?.message ?? ""), /Linked threads: 1/);

  // Slack App Home opened publishes personalized Block Kit home view
  const homeRaw = JSON.stringify({
    type: "event_callback",
    api_app_id: "A1",
    event_id: "EvHome1",
    team_id: "T1",
    event: { type: "app_home_opened", user: "U1", tab: "home" },
  });
  hub.receive("slack", homeRaw, signSlack(homeRaw, "s-sign", clock));
  await hub.drain();
  const homeCall = apiCalls.find((c) => c.path === "/api/views.publish");
  assert.ok(homeCall);
  assert.equal(homeCall.body?.user_id, "U1");

  // Poll triggers QA request ONCE across both providers (no double page!) AND fires scheduled Monday 09:00 digest ONCE
  await hub.poll();
  await hub.poll();
  const qaPosts = apiCalls.filter(
    (c) =>
      (c.path === "/api/chat.postMessage" || c.path === "/api/v4/posts") &&
      /QA requested for/.test(String(c.body?.text ?? c.body?.message ?? "")),
  );
  assert.equal(qaPosts.length, 1);
  const digestPosts = apiCalls.filter(
    (c) =>
      c.path === "/api/chat.postMessage" &&
      /Active channel digest/.test(String(c.body?.text ?? "")),
  );
  assert.equal(digestPosts.length, 1);

  db.close();
});

test("startTeamChatServer wires config-driven repos and GitHub PR inspector from env", async () => {
  const dir = mkdtempSync(join(tmpdir(), "hexy-srv-cfg-"));
  try {
    mkdirSync(join(dir, "repo/src"), { recursive: true });
    writeFileSync(join(dir, "repo/src/billing.ts"), "export function chargeInvoice() {}\n");
    const git = (args: string[]) =>
      execFileSync("git", ["-C", join(dir, "repo"), ...args], {
        env: {
          ...process.env,
          GIT_AUTHOR_NAME: "Test",
          GIT_AUTHOR_EMAIL: "test@example.com",
          GIT_COMMITTER_NAME: "Test",
          GIT_COMMITTER_EMAIL: "test@example.com",
        },
      });
    git(["init", "-q"]);
    git(["add", "."]);
    git(["commit", "-q", "-m", "init"]);

    const cfgPath = join(dir, "hub.json");
    const dbPath = join(dir, "hub.sqlite");
    writeFileSync(
      cfgPath,
      JSON.stringify({
        github: { tokenEnv: "GH_READ" },
        repos: [
          { name: "billing", path: join(dir, "repo"), areas: [{ root: "src/", checks: ["unit"] }] },
        ],
        channels: [
          {
            provider: "slack",
            app: "A1",
            workspace: "T1",
            channel: "C1",
            bot: "B1",
            members: { U1: "owner" },
            linear: { organization: "org", team: "team", project: "project", create: false },
          },
        ],
      }),
    );
    const srv = await startTeamChatServer({
      configPath: cfgPath,
      dbPath,
      port: 0,
      env: { CHAT_SIGNING: "signing", CHAT_TOKEN: "tok", CHAT_LINEAR: "lin", GH_READ: "gh-secret" },
      request: async () => Response.json({ ok: true, channel: "C1", ts: "125.000001" }),
    });
    try {
      const res = await fetch(`http://127.0.0.1:${srv.port}/healthz`);
      assert.equal(res.status, 200);
    } finally {
      await srv.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("failed QA and digest deliveries stay retryable and checkPublication blocks secrets in Home and digests", async () => {
  const db = new DatabaseSync(":memory:");
  const clock = Date.UTC(2026, 11, 21, 9, 0, 0);
  const config = {
    provider: "slack" as const,
    app: "A1",
    workspace: "T1",
    channel: "C1",
    bot: "B1",
    scheduledDigest: { hourUtc: 9, daysOfWeek: [1] },
    members: { U1: "owner", U2: "qa" } as const,
    contacts: { qa: "U2" } as const,
    linear: { organization: "org", team: "team", project: "project", create: false },
  };
  const env = { CHAT_SIGNING: "signing", CHAT_TOKEN: "super-secret-tok", CHAT_LINEAR: "lin" };
  let failOnce = true;
  let digestFails = true;
  const issueId = "44444444-4444-4444-8444-444444444444";
  const desc = "Acceptance criteria\n1. Check retry";
  const scopeHash = digest(["Safe title", desc]);
  const qaSha = "e".repeat(40);
  const published: string[] = [];

  const chat = teamChat(
    db,
    config,
    env,
    async (url, init) => {
      const path = new URL(String(url)).pathname;
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
      if (path === "/graphql") {
        const team = { id: "team", visibility: "private" };
        return Response.json({
          data: {
            organization: { id: "org" },
            team,
            project: { id: "project" },
            issues: {
              nodes: [
                {
                  id: issueId,
                  identifier: "DEV-444",
                  title: "Safe title",
                  description: desc,
                  team,
                  project: { id: "project" },
                  state: { name: "In Progress", type: "started" },
                },
              ],
              pageInfo: { hasNextPage: false },
            },
          },
        });
      }
      if (path === "/api/chat.postMessage") {
        const text = String(body.text ?? "");
        if (/QA requested/.test(text) && failOnce) {
          failOnce = false;
          return new Response("down", { status: 503 });
        }
        if (/Active channel digest/.test(text) && digestFails) {
          digestFails = false;
          return Response.json({ ok: false, error: "channel_not_found" });
        }
        published.push(text);
        return Response.json({ ok: true, channel: "C1", ts: "125.000001" });
      }
      if (path === "/api/views.publish") {
        published.push(`HOME:${JSON.stringify(body.view)}`);
        return Response.json({ ok: true });
      }
      throw Error(`unexpected ${path}`);
    },
    (ticket) => (ticket.issue === issueId && ticket.scopeHash === scopeHash ? qaSha : undefined),
    { now: () => clock },
  );

  const attachRaw = JSON.stringify({
    type: "event_callback",
    api_app_id: "A1",
    team_id: "T1",
    event: {
      type: "message",
      channel: "C1",
      user: "U1",
      text: "hexy attach DEV-444",
      ts: "100.000001",
    },
  });
  chat.receive(attachRaw, signSlack(attachRaw, "signing", clock));
  await chat.drain();

  // First poll fails QA delivery (503) and digest (ok:false) -> neither slot/claim stays stuck
  await chat.poll();
  assert.equal(published.filter((p) => /QA requested/.test(p)).length, 0);
  assert.equal(published.filter((p) => /Active channel digest/.test(p)).length, 0);

  // Second poll retries and succeeds for both
  await chat.poll();
  assert.equal(published.filter((p) => /QA requested/.test(p)).length, 1);
  assert.equal(published.filter((p) => /Active channel digest/.test(p)).length, 1);

  // Inject a saved thread title containing the configured token -> Home view must withhold via checkPublication
  db.prepare("UPDATE team_threads SET data=json_set(data,'$.title',?)").run(
    "Leaked super-secret-tok",
  );
  const homeRaw = JSON.stringify({
    type: "event_callback",
    api_app_id: "A1",
    event_id: "EvHomeSec",
    team_id: "T1",
    event: { type: "app_home_opened", user: "U1", tab: "home" },
  });
  chat.receive(homeRaw, signSlack(homeRaw, "signing", clock));
  await chat.drain();
  assert.equal(published.filter((p) => p.startsWith("HOME:")).length, 0);
  db.close();
});
