import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHmac } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { destinations } from "../src/automation/notifications.ts";
import { digest } from "../src/core.ts";
import { chatAccepted, teamChat, teamChatHub } from "../src/team-chat.ts";
import { discoverRepoScope, formatProposalReply, scopeConversation } from "../src/team-chat-ai.ts";
import { startTeamChatServer } from "../src/team-chat-server.ts";
import {
  connectMattermostWebSocket,
  connectSlackSocketMode,
  type SocketLike,
} from "../src/team-chat-transports.ts";

function signSlack(body: string, secret = "signing", nowMs = Date.now()) {
  const stamp = String(Math.floor(nowMs / 1000));
  return {
    "x-slack-request-timestamp": stamp,
    "x-slack-signature": `v0=${createHmac("sha256", secret).update(`v0:${stamp}:${body}`).digest("hex")}`,
  };
}

class FakeSocket implements SocketLike {
  readyState = 1;
  sent: string[] = [];
  closed = false;
  listeners = new Map<string, ((evt: unknown) => void)[]>();
  addEventListener(type: string, listener: (evt: unknown) => void) {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }
  send(data: string) {
    this.sent.push(data);
  }
  close() {
    this.closed = true;
    this.readyState = 3;
  }
  emit(type: string, evt: unknown) {
    for (const fn of this.listeners.get(type) ?? []) fn(evt);
  }
}

test("teamChatHub runs Slack and Mattermost in one DB and validates chatAccepted for both", async () => {
  const db = new DatabaseSync(":memory:");
  const hubConfig = {
    channels: [
      {
        provider: "slack" as const,
        app: "A1",
        workspace: "T1",
        channel: "C1",
        bot: "B1",
        signingEnv: "SLACK_SIGN",
        tokenEnv: "SLACK_TOK",
        members: { U1: "owner", U2: "qa", U5: "developer" } as const,
        linear: { organization: "org", team: "team", project: "project", create: true },
      },
      {
        provider: "mattermost" as const,
        origin: "https://chat.test",
        workspace: "M1",
        channel: "MC1",
        bot: "MB1",
        signingEnv: "MM_SIGN",
        tokenEnv: "MM_TOK",
        members: { MU1: "owner", MU2: "qa", MU5: "developer" } as const,
        linear: { organization: "org", team: "team", project: "project", create: true },
      },
    ],
  };
  const env = {
    SLACK_SIGN: "s-sign",
    SLACK_TOK: "s-tok",
    MM_SIGN: "m-sign",
    MM_TOK: "m-tok",
    CHAT_LINEAR: "lin",
  };
  const issues = new Map<string, Record<string, unknown>>();
  const hashes = new Map<string, string>();
  const mmPosts = new Map<string, Record<string, unknown>>();
  let seq = 0;

  const request: typeof fetch = async (url, init) => {
    const path = new URL(String(url)).pathname;
    if (path.startsWith("/api/v4/posts/")) {
      return Response.json(mmPosts.get(path.split("/").at(-1) ?? "") ?? {});
    }
    const body = JSON.parse(String(init?.body));
    if (path === "/graphql") {
      const team = { id: "team", visibility: "private" };
      if (body.query.includes("issueCreate")) {
        seq++;
        const input = body.variables.input;
        const rec = {
          id: input.id,
          identifier: `DEV-${seq}`,
          url: `https://linear.app/org/issue/DEV-${seq}`,
          title: input.title,
          description: input.description,
          team,
          project: { id: "project" },
          state: { name: "Backlog", type: "backlog" },
        };
        issues.set(input.id, rec);
        hashes.set(input.id, digest([input.title, input.description]));
        return Response.json({ data: { issueCreate: { success: true, issue: rec } } });
      }
      const idVar = body.variables?.id;
      const found = idVar ? issues.get(idVar) : undefined;
      return Response.json({
        data: {
          organization: { id: "org" },
          team,
          project: { id: "project" },
          issues: { nodes: found ? [found] : [], pageInfo: { hasNextPage: false } },
        },
      });
    }
    if (path === "/api/chat.postMessage") {
      return Response.json({ ok: true, channel: "C1", ts: "124.000001" });
    }
    if (path === "/api/v4/posts") {
      return Response.json({ id: "mm-reply", channel_id: "MC1" });
    }
    throw Error(`unexpected ${path}`);
  };

  const hub = teamChatHub(db, hubConfig, env, request);
  let n = 0;
  const slackSend = (text: string, user = "U1") => {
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
        ts: `123.${String(n).padStart(6, "0")}`,
        thread_ts: "123.000001",
      },
    });
    hub.receive("slack", raw, signSlack(raw, "s-sign"));
  };
  const mmSend = (text: string, user = "MU1") => {
    n++;
    const post = `mp${n}`;
    mmPosts.set(post, {
      id: post,
      channel_id: "MC1",
      user_id: user,
      message: text,
      root_id: mmPosts.size === 0 ? "" : "mp6",
      delete_at: 0,
    });
    hub.receive(
      "mattermost",
      JSON.stringify({
        team_id: "M1",
        channel_id: "MC1",
        user_id: user,
        token: "m-sign",
        post_id: post,
        text,
      }),
      {},
    );
  };

  const sha1 = "1".repeat(40);
  slackSend("hexy scope Slack ticket");
  slackSend("hexy criterion Slack passes");
  slackSend("hexy create");
  slackSend(`hexy build 101 ${sha1}`, "U5");
  slackSend("hexy pass 1 101", "U2");
  await hub.drain();

  const sha2 = "2".repeat(40);
  mmSend("hexy scope Mattermost ticket");
  mmSend("hexy criterion Mattermost passes");
  mmSend("hexy create");
  mmSend(`hexy build 202 ${sha2}`, "MU5");
  mmSend("hexy pass 1 202", "MU2");
  await hub.drain();

  const [id1, id2] = [...issues.keys()];
  assert.ok(id1 && id2);
  assert.equal(
    chatAccepted(db, hubConfig, {
      organization: "org",
      team: "team",
      project: "project",
      issue: id1,
      build: sha1,
      scopeHash: hashes.get(id1)!,
    }),
    true,
  );
  assert.equal(
    chatAccepted(db, hubConfig, {
      organization: "org",
      team: "team",
      project: "project",
      issue: id2,
      build: sha2,
      scopeHash: hashes.get(id2)!,
    }),
    true,
  );
  db.close();
});

test("attach by identifier/URL, live edits, stateName polling, multi-hat workflows, nudges & per-thread isolation", async () => {
  const db = new DatabaseSync(":memory:");
  let clock = Date.UTC(2026, 11, 20, 12, 0, 0);
  const config = {
    provider: "slack" as const,
    app: "A1",
    workspace: "T1",
    channel: "C1",
    bot: "B1",
    audience: "restricted" as const,
    editableCard: true,
    members: {
      U1: "owner",
      U2: "qa",
      U3: "designer",
      U4: "graphics",
      U5: "developer",
    } as const,
    contacts: { qa: "U2", designer: "U3", graphics: "U4", developer: "U5" } as const,
    nudges: { staleHours: 24, maxNudges: 1, quietStartUtc: 22, quietEndUtc: 6 },
    linear: {
      organization: "org",
      team: "team",
      project: "project",
      create: true,
      authorize: true,
      executeLabel: "LBL_HEXY",
      commentSync: true,
    },
  };
  const env = { CHAT_SIGNING: "signing", CHAT_TOKEN: "tok", CHAT_LINEAR: "lin" };
  let stateName = "Ready to fix";
  let prChecks = "pending";
  const linearComments: string[] = [];
  const labelUpdates: string[][] = [];
  const createdChildren: string[] = [];
  const posted: { path: string; text: string; blocks?: unknown }[] = [];
  let failThread2Once = true;

  const existingId = "11111111-1111-4111-8111-111111111111";
  let existingDesc = "Acceptance criteria\n1. Keyboard never hides submit button";
  let existingLabels = ["LBL_BUG"];

  const request: typeof fetch = async (url, init) => {
    const path = new URL(String(url)).pathname;
    const body = JSON.parse(String(init?.body));
    if (path === "/graphql") {
      const team = { id: "team", visibility: "private" };
      const currentIssue = () => ({
        id: existingId,
        identifier: "DEV-4038",
        url: "https://linear.app/org/issue/DEV-4038/fix-keyboard",
        title: "Fix feedback keyboard",
        description: existingDesc,
        team,
        project: { id: "project" },
        state: { name: stateName, type: "started" },
        labels: { nodes: existingLabels.map((id) => ({ id, name: id })) },
      });
      if (body.query.includes("issueUpdate")) {
        if (body.variables.input.description !== undefined) {
          existingDesc = body.variables.input.description;
        }
        if (body.variables.input.labelIds !== undefined) {
          existingLabels = body.variables.input.labelIds;
          labelUpdates.push(existingLabels);
        }
        return Response.json({ data: { issueUpdate: { success: true, issue: currentIssue() } } });
      }
      if (body.query.includes("commentCreate")) {
        linearComments.push(body.variables.input.body);
        return Response.json({ data: { commentCreate: { success: true, comment: { id: "c1" } } } });
      }
      if (body.query.includes("issueCreate")) {
        createdChildren.push(body.variables.input.parentId ?? "");
        const child = {
          id: body.variables.input.id,
          identifier: "DEV-4039",
          url: "https://linear.app/org/issue/DEV-4039",
          title: body.variables.input.title,
          description: body.variables.input.description,
          team,
          project: { id: "project" },
          state: { name: "Backlog", type: "backlog" },
        };
        return Response.json({ data: { issueCreate: { success: true, issue: child } } });
      }
      return Response.json({
        data: {
          organization: { id: "org" },
          team,
          project: { id: "project" },
          issues: { nodes: [currentIssue()], pageInfo: { hasNextPage: false } },
        },
      });
    }
    if (path === "/api/chat.postMessage" || path === "/api/chat.update") {
      if (failThread2Once && body.thread_ts === "200.000001") {
        failThread2Once = false;
        return new Response("boom", { status: 503 });
      }
      posted.push({ path, text: body.text, blocks: body.blocks });
      return Response.json({ ok: true, channel: "C1", ts: body.ts ?? "999.000001" });
    }
    throw Error(`unexpected ${path}`);
  };

  let qaState: { sha: string; ready: boolean; buildLabel?: string } | undefined;
  const chat = teamChat(db, config, env, request, () => qaState, {
    now: () => clock,
    inspectPR: async () => ({ state: "open", checks: prChecks, reviewFindings: 2 }),
  });

  let n = 0;
  const send = (text: string, user = "U1", root = "100.000001") => {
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
    chat.receive(raw, signSlack(raw, "signing", clock));
  };

  // Attach by Linear URL (imports criterion #1)
  send("hexy attach https://linear.app/org/issue/DEV-4038/fix-keyboard");
  await chat.drain();
  assert.match(posted.at(-1)?.text ?? "", /DEV-4038.*Ready to fix.*0\/1 criteria/);
  assert.ok(Array.isArray(posted.at(-1)?.blocks));

  // Second update edits existing status card via chat.update
  send("hexy edit criterion 1 Submit button stays above iOS keyboard");
  await chat.drain();
  assert.equal(posted.at(-1)?.path, "/api/chat.update");
  assert.match(existingDesc, /Submit button stays above iOS keyboard/);

  // Explicit authorize adds LBL_HEXY while preserving existing human label LBL_BUG
  send("hexy authorize", "U5"); // Developer denied
  await chat.drain();
  assert.equal(labelUpdates.length, 0);
  send("hexy authorize", "U1"); // Owner allowed
  await chat.drain();
  assert.deepEqual(labelUpdates[0], ["LBL_BUG", "LBL_HEXY"]);

  // Split child issue
  send("hexy split Handle Android insets", "U1");
  await chat.drain();
  assert.equal(createdChildren[0], existingId);

  // Designer decision + signoff + graphics request/delivery + developer claim + PR link
  send("hexy design Keep 16pt padding https://figma.com/file/abc", "U3");
  await chat.drain();
  send("hexy design-pass", "U3");
  await chat.drain();
  send("hexy asset request Transparent loading Lottie 200x200", "U3");
  await chat.drain();
  assert.match(posted.at(-1)?.text ?? "", /<@U4> Handoff to graphics/);
  send("hexy asset deliver assets/loading-v2.json", "U4");
  await chat.drain();
  assert.match(posted.at(-1)?.text ?? "", /<@U5> Handoff to developer/);
  send("hexy claim iOS keyboard layout", "U5");
  await chat.drain();
  send("hexy pr https://github.com/org/app/pull/88", "U5");
  await chat.drain();
  // Restricted audience must not leak private PR URL in summary
  assert.doesNotMatch(posted.at(-1)?.text ?? "", /github\.com\/org\/app\/pull\/88/);

  // Poll detects workflow stateName change within same state.type ('started') + PR CI failure + pending build
  const sha = "c".repeat(40);
  stateName = "Ready for QA";
  prChecks = "failed";
  qaState = { sha, ready: false };
  await chat.poll();
  assert.ok(posted.some((p) => /Ready for QA/.test(p.text)));
  assert.ok(posted.some((p) => /CI failed/.test(p.text)));
  assert.ok(posted.some((p) => /waiting for an installable build/.test(p.text)));

  // Once installable build is ready, QA gets paged with build label
  qaState = { sha, ready: true, buildLabel: "310" };
  await chat.poll();
  assert.ok(posted.some((p) => /<@U2> QA requested for build 310/.test(p.text)));

  // Developer submits build by registered label, QA fails with reason -> syncs comment to Linear
  send("hexy build 310", "U5");
  await chat.drain();
  send("hexy fail 1 310 Still overlaps on iPhone SE", "U2");
  await chat.drain();
  assert.match(
    linearComments[0] ?? "",
    /QA failed criterion 1 on build 310: Still overlaps on iPhone SE/,
  );

  // Channel queries: blocked & needs-me
  send("hexy blocked", "U1", "300.000001");
  await chat.drain();
  assert.match(posted.at(-1)?.text ?? "", /Blocked items \(1\)/);

  // Per-thread error isolation: thread 200 fails once while thread 400 succeeds in same drain()
  send("hexy scope Thread A", "U1", "200.000001");
  send("hexy scope Thread B", "U1", "400.000001");
  await chat.drain();
  assert.ok(posted.some((p) => /Draft started/.test(p.text)));

  // Proactive stale nudge: skipped during quiet hours (23:00 UTC), fires after quiet hours (14:00 UTC next day), respects maxNudges=1
  clock = Date.UTC(2026, 11, 21, 23, 0, 0);
  await chat.poll();
  assert.equal(posted.filter((p) => /Reminder:/.test(p.text)).length, 0);
  clock = Date.UTC(2026, 11, 22, 14, 0, 0);
  await chat.poll();
  assert.equal(posted.filter((p) => /Reminder:/.test(p.text)).length, 1);
  clock = Date.UTC(2026, 11, 24, 14, 0, 0);
  await chat.poll();
  assert.equal(posted.filter((p) => /Reminder:/.test(p.text)).length, 1);

  db.close();
});

test("AI conversational scoping uses repo discovery + Linear search and stays strictly advisory", async () => {
  const dir = mkdtempSync(join(tmpdir(), "hexy-chat-repo-"));
  try {
    mkdirSync(join(dir, "src/feedback"), { recursive: true });
    writeFileSync(
      join(dir, "src/feedback/modal.ts"),
      "// Multibyte UTF-8 — 日本語 🚀\nexport function renderFeedbackModal() { return 'keyboard submit'; }\n",
    );
    writeFileSync(
      join(dir, "src/feedback/modal.test.ts"),
      "// More UTF-8 — テスト ✅\nimport { renderFeedbackModal } from './modal.ts';\nrenderFeedbackModal();\n",
    );
    const git = (args: string[]) =>
      execFileSync("git", ["-C", dir, ...args], {
        env: {
          ...process.env,
          GIT_AUTHOR_NAME: "Test",
          GIT_AUTHOR_EMAIL: "test@example.com",
          GIT_COMMITTER_NAME: "Test",
          GIT_COMMITTER_EMAIL: "test@example.com",
        },
      })
        .toString()
        .trim();
    git(["init", "-q"]);
    git(["add", "."]);
    git(["commit", "-q", "-m", "init"]);
    const commit = git(["rev-parse", "HEAD"]);

    const discovered = discoverRepoScope("feedback keyboard submit modal", {
      name: "app",
      path: dir,
      commit,
      areas: [{ root: "src/", checks: ["unit"] }],
    });
    assert.ok(discovered.code.includes("src/feedback/modal.ts"));
    assert.ok(discovered.tests.includes("src/feedback/modal.test.ts"));

    // Restricted audience hides both candidate surfaces and LLM-chosen relatedMatch identifiers
    const restrictedReply = formatProposalReply(
      {
        reply: "Scoped summary.",
        relatedMatch: { identifier: "DEV-12", reason: "Internal issue title" },
      },
      [discovered],
      true,
    );
    assert.doesNotMatch(restrictedReply, /DEV-12/);
    assert.doesNotMatch(restrictedReply, /src\/feedback\/modal\.ts/);

    // Verify model output containing a secret falls back safely
    const safeFallback = await scopeConversation({
      message: "Keyboard covers submit",
      senderRole: "owner",
      criteria: [],
      notes: [],
      relatedIssues: [],
      repoPlans: [discovered],
      secrets: ["super-secret-token"],
      engine: async () => JSON.stringify({ reply: "Leaked super-secret-token" }),
    });
    assert.doesNotMatch(safeFallback.reply, /super-secret-token/);
    assert.match(safeFallback.reply, /withheld by publication safety check/i);
    assert.equal(safeFallback.relatedMatch, undefined);

    // Full end-to-end natural-language thread in teamChat
    const db = new DatabaseSync(":memory:");
    const replies: string[] = [];
    let creates = 0;
    const chat = teamChat(
      db,
      {
        provider: "slack",
        app: "A1",
        workspace: "T1",
        channel: "C1",
        bot: "U100",
        ai: { enabled: true, personality: "concise", naturalLanguage: true },
        members: { U1: "owner", U3: "designer" },
        linear: { organization: "org", team: "team", project: "project", create: true },
      },
      { CHAT_SIGNING: "signing", CHAT_TOKEN: "tok", CHAT_LINEAR: "lin" },
      async (url, init) => {
        const path = new URL(String(url)).pathname;
        const body = JSON.parse(String(init?.body));
        if (path === "/graphql") {
          const team = { id: "team", visibility: "private" };
          if (body.query.includes("issueCreate")) {
            creates++;
            const input = body.variables.input;
            return Response.json({
              data: {
                issueCreate: {
                  success: true,
                  issue: {
                    id: input.id,
                    identifier: "DEV-77",
                    team,
                    project: { id: "project" },
                    state: { name: "Backlog", type: "backlog" },
                  },
                },
              },
            });
          }
          return Response.json({
            data: {
              organization: { id: "org" },
              team,
              project: { id: "project" },
              issues: {
                nodes: [
                  {
                    id: "22222222-2222-4222-8222-222222222222",
                    identifier: "DEV-12",
                    title: "Feedback modal keyboard overlap",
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
        replies.push(body.text);
        return Response.json({ ok: true, channel: "C1", ts: "124.000001" });
      },
      undefined,
      {
        repos: [{ name: "app", path: dir, commit, areas: [{ root: "src/", checks: ["unit"] }] }],
        engine: async () =>
          JSON.stringify({
            reply: "Found related work in DEV-12 and identified src/feedback/modal.ts.",
            proposedTitle: "Keep feedback submit visible above keyboard",
            proposedCriteria: [
              "Submit button stays visible when the iOS keyboard opens",
              "Validation message remains readable without scrolling off-screen",
            ],
            questions: [
              {
                role: "designer",
                question: "Should the modal scroll or pin the footer above the keyboard?",
                recommendation: "Pin footer with 16pt inset.",
              },
            ],
            relatedMatch: { identifier: "DEV-12", reason: "Same feedback modal keyboard issue." },
            nextRole: "designer",
          }),
      },
    );

    const raw = JSON.stringify({
      type: "event_callback",
      api_app_id: "A1",
      team_id: "T1",
      event: {
        type: "app_mention",
        channel: "C1",
        user: "U1",
        text: "<@U100> users can't tap submit when the keyboard opens on feedback modal",
        ts: "123.000001",
      },
    });
    chat.receive(raw, signSlack(raw));
    await chat.drain();
    // Advisory only: zero issues created by LLM turn
    assert.equal(creates, 0);
    assert.match(replies.at(-1) ?? "", /DEV-12/);
    assert.match(replies.at(-1) ?? "", /src\/feedback\/modal\.ts/);
    assert.match(replies.at(-1) ?? "", /\[designer\]/);

    // Human explicitly adopts proposal then creates issue
    const applyRaw = JSON.stringify({
      type: "event_callback",
      api_app_id: "A1",
      team_id: "T1",
      event: {
        type: "message",
        channel: "C1",
        user: "U1",
        text: "hexy apply-proposal",
        ts: "123.000002",
        thread_ts: "123.000001",
      },
    });
    chat.receive(applyRaw, signSlack(applyRaw));
    await chat.drain();
    assert.match(replies.at(-1) ?? "", /0\/2 criteria verified/);
    db.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Slack Socket Mode, Mattermost WebSocket (private/DM/active thread), interactive actions & HTTP server", async () => {
  // 1. Socket Mode client acks envelope_id and forwards event
  const sock = new FakeSocket();
  const seen: string[] = [];
  const sm = await connectSlackSocketMode({
    appToken: "xapp-test",
    request: async () => Response.json({ ok: true, url: "wss://wss-primary.slack.com/link" }),
    webSocket: () => sock,
    onEvent: (env) => {
      seen.push(env.type);
    },
  });
  sock.emit("message", {
    data: JSON.stringify({ envelope_id: "env-1", type: "events_api", payload: { ok: true } }),
  });
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(seen, ["events_api"]);
  assert.equal(JSON.parse(sock.sent[0]!).envelope_id, "env-1");
  sm.close();
  assert.equal(sock.closed, true);

  // 2. Mattermost WebSocket handles private channel, DM, @mention, and active thread reply without 'hexy'
  const mmSock = new FakeSocket();
  const db = new DatabaseSync(":memory:");
  const mmReplies: { channel: string; message: string }[] = [];
  const mmChat = teamChat(
    db,
    {
      provider: "mattermost",
      origin: "https://chat.test",
      workspace: "T1",
      channel: "PRIV1",
      bot: "BOT1",
      botUsername: "hexybot",
      allowDirectMessages: true,
      members: { U1: "owner" },
      linear: { organization: "org", team: "team", project: "project", create: false },
    },
    { CHAT_SIGNING: "mm-sign", CHAT_TOKEN: "mm-tok", CHAT_LINEAR: "lin" },
    async (url, init) => {
      const path = new URL(String(url)).pathname;
      const body = JSON.parse(String(init?.body));
      if (path === "/api/v4/posts") {
        mmReplies.push({ channel: body.channel_id, message: body.message });
        return Response.json({ id: "r1", channel_id: body.channel_id });
      }
      throw Error(`unexpected ${path}`);
    },
  );
  const mmConn = connectMattermostWebSocket({
    origin: "https://chat.test",
    token: "mm-tok",
    botId: "BOT1",
    webSocket: () => mmSock,
    onPost: (p) => {
      mmChat.receiveWebSocketPost(p);
    },
  });
  mmSock.emit("open", {});
  assert.equal(JSON.parse(mmSock.sent[0]!).action, "authentication_challenge");

  // Private channel @hexybot mention
  mmSock.emit("message", {
    data: JSON.stringify({
      event: "posted",
      data: {
        channel_type: "P",
        team_id: "T1",
        post: JSON.stringify({
          id: "post1",
          channel_id: "PRIV1",
          user_id: "U1",
          message: "@hexybot scope Private channel task",
          root_id: "",
          delete_at: 0,
        }),
      },
    }),
  });
  await new Promise((r) => setTimeout(r, 10));
  await mmChat.drain();
  assert.match(mmReplies.at(-1)?.message ?? "", /Draft started/);

  // Active thread follow-up WITHOUT 'hexy' or '@hexybot' prefix
  mmSock.emit("message", {
    data: JSON.stringify({
      event: "posted",
      data: {
        channel_type: "P",
        team_id: "T1",
        post: JSON.stringify({
          id: "post2",
          channel_id: "PRIV1",
          user_id: "U1",
          message: "criterion Works in private channels",
          root_id: "post1",
          delete_at: 0,
        }),
      },
    }),
  });
  await new Promise((r) => setTimeout(r, 10));
  await mmChat.drain();
  assert.match(mmReplies.at(-1)?.message ?? "", /0\/1 criteria/);

  // Direct message ('D') accepted when allowDirectMessages=true
  mmSock.emit("message", {
    data: JSON.stringify({
      event: "posted",
      data: {
        channel_type: "D",
        post: JSON.stringify({
          id: "dm1",
          channel_id: "DM_CHAN",
          user_id: "U1",
          message: "hexy digest",
          root_id: "",
          delete_at: 0,
        }),
      },
    }),
  });
  await new Promise((r) => setTimeout(r, 10));
  await mmChat.drain();
  assert.equal(mmReplies.at(-1)?.channel, "DM_CHAN");
  assert.match(mmReplies.at(-1)?.message ?? "", /Active channel digest/);
  mmConn.close();
  db.close();

  // 3. HTTP server routes: /healthz, /slack/commands, /slack/actions, /mattermost/actions & graceful shutdown
  const dir = mkdtempSync(join(tmpdir(), "hexy-chat-srv-"));
  try {
    const cfgPath = join(dir, "chat.json");
    const dbPath = join(dir, "chat.sqlite");
    writeFileSync(
      cfgPath,
      JSON.stringify({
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
          {
            provider: "mattermost",
            origin: "https://chat.test",
            workspace: "M1",
            channel: "MC1",
            bot: "MB1",
            members: { MU1: "owner" },
            linear: { organization: "org", team: "team", project: "project", create: false },
          },
        ],
      }),
    );
    const srv = await startTeamChatServer({
      configPath: cfgPath,
      dbPath,
      port: 0,
      env: { CHAT_SIGNING: "signing", CHAT_TOKEN: "tok", CHAT_LINEAR: "lin" },
      request: async () =>
        Response.json({ ok: true, channel: "C1", channel_id: "MC1", id: "r1", ts: "125.000001" }),
    });
    try {
      const healthRes = await fetch(`http://127.0.0.1:${srv.port}/healthz`);
      assert.equal(healthRes.status, 200);
      const healthBody = (await healthRes.json()) as { ok: boolean; channels: unknown[] };
      assert.equal(healthBody.ok, true);
      assert.equal(healthBody.channels.length, 2);

      // Slack slash command
      const slashRaw = new URLSearchParams({
        team_id: "T1",
        api_app_id: "A1",
        channel_id: "C1",
        user_id: "U1",
        trigger_id: "trig1",
        text: "digest",
      }).toString();
      const slashRes = await fetch(`http://127.0.0.1:${srv.port}/slack/commands`, {
        method: "POST",
        headers: signSlack(slashRaw),
        body: slashRaw,
      });
      assert.equal(slashRes.status, 200);
      const slashJson = (await slashRes.json()) as { text: string };
      assert.match(slashJson.text, /Queued command/);

      // Slack interactive button action
      const actionRaw = new URLSearchParams({
        payload: JSON.stringify({
          type: "block_actions",
          api_app_id: "A1",
          team: { id: "T1" },
          user: { id: "U1" },
          channel: { id: "C1" },
          message: { ts: "123.000001" },
          actions: [
            {
              action_id: "hexy_action_0",
              action_ts: "123.000099",
              value: JSON.stringify({ root: "123.000001", command: "pause" }),
            },
          ],
        }),
      }).toString();
      const actRes = await fetch(`http://127.0.0.1:${srv.port}/slack/actions`, {
        method: "POST",
        headers: signSlack(actionRaw),
        body: actionRaw,
      });
      assert.equal(actRes.status, 200);

      // Mattermost interactive button action
      const mmActRes = await fetch(`http://127.0.0.1:${srv.port}/mattermost/actions`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-hexybot-action-token": "signing",
        },
        body: JSON.stringify({
          team_id: "M1",
          channel_id: "MC1",
          user_id: "MU1",
          post_id: "mp1",
          trigger_id: "mtrig1",
          context: { root: "mp1", command: "pause" },
        }),
      });
      assert.equal(mmActRes.status, 200);
    } finally {
      await srv.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("gateway notifications accept mattermost as a first-class destination type", () => {
  const routes = destinations([
    { id: "MM_ENG", type: "mattermost", events: ["waiting", "checks_failed"] },
  ]);
  assert.equal(routes.length, 1);
  assert.equal(routes[0]?.type, "mattermost");
});
