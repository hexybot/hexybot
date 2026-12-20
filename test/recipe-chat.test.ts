import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { deliver, journal } from "../src/recipes/chat.ts";
import { configure, report, sample } from "../src/recipes/index.ts";

const c = configure({
  repo: "org/demo",
  repoId: 7,
  recipes: ["ci", "release"],
  notify: "attention",
});
const now = Date.parse("2026-03-01T04:00:00.550Z");
const slack = { repoId: 7, provider: "slack", channel: "C12345", users: ["U12345"] };
const env = (route: object = slack) => ({
  HEXYBOT_RECIPE_CHAT: JSON.stringify(route),
  HEXYBOT_RECIPE_TOKEN: "synthetic",
});
test("recipe CLI previews, records only counts, and fails visibly on missing evidence", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "recipes-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const conf = join(dir, "policy.json"),
    src = join(dir, "input.json"),
    db = join(dir, "history.sqlite");
  const cli = (...args: string[]) =>
    execFileSync(
      process.execPath,
      [process.env.TEST_DIST ? "dist/cli.js" : "src/cli.ts", "recipes", ...args],
      { encoding: "utf8", stdio: "pipe" },
    );
  writeFileSync(conf, JSON.stringify(c));
  writeFileSync(src, JSON.stringify(sample(7)));
  assert.match(cli("try", conf), /Run 42/);
  assert.match(cli("record", conf, db, src), /Run 42/);
  const history = cli("history", conf, db);
  assert.doesNotMatch(history, /Run 42|zero totals/);
  assert.match(history, /"count":1/);
  writeFileSync(src, JSON.stringify({ repoId: 7 }));
  assert.throws(
    () => cli("run", conf, src),
    (e: unknown) => (e as { status: number }).status === 3,
  );
});
test("chat reads a current scoped summary only and answers allowlisted plain requests once", async (t) => {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  const log = journal(db, c);
  log.record(report(c, sample(7)), now);
  assert.equal(journal(db, { ...c, repoId: 8 }).history().length, 0);
  assert.equal(journal(db, { ...c, recipes: ["ci"] }).history().length, 0);
  const msg = { user: "U12345", text: "!hexybot ci", ts: String(now / 1000) };
  const posts: string[] = [];
  const fake: typeof fetch = async (url, init) => {
    assert.equal(init?.redirect, "error");
    if (init?.method === "POST") {
      assert.equal(String(url), "https://slack.com/api/chat.postMessage");
      posts.push(String(init.body));
      return Response.json({ ok: true });
    }
    assert.match(String(url), /^https:\/\/slack\.com\/api\/conversations.history\?/);
    return Response.json({
      ok: true,
      messages: [
        { ...msg, user: "U22222", ts: String((now - 1000) / 1000) },
        { ...msg, bot_id: "B1", ts: String((now - 2000) / 1000) },
        { ...msg, text: "!hexybot approve" },
        { ...msg, edited: {}, ts: String((now - 3000) / 1000) },
        { ...msg, ts: "1.0" },
        msg,
      ],
    });
  };
  assert.equal(await deliver(log, "chat", env(), fake, now), 1);
  assert.equal(await deliver(log, "chat", env(), fake, now), 0);
  assert.match(posts[0] ?? "", /CI doctor.*1/);
  assert.doesNotMatch(posts[0] ?? "", /release|Run 42|zero totals|synthetic/i);
  await assert.rejects(deliver(log, "chat", env({ ...slack, repoId: 9 }), fake, now));
  assert.equal(await deliver(log, "chat", env(), fake, now + 90000000), 0);
  assert.equal(posts.length, 1);
});
test("Discord summaries suppress unchanged alerts, isolate channels, and disable mentions", async (t) => {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  const log = journal(db, c);
  const route = env({
    provider: "discord",
    channel: "123456789012345678",
    users: ["223456789012345678"],
    repoId: 7,
  });
  const bodies: string[] = [];
  const fake: typeof fetch = async (url, init) => {
    assert.equal(String(url), "https://discord.com/api/v10/channels/123456789012345678/messages");
    bodies.push(String(init?.body));
    return Response.json({ id: "1" });
  };
  log.record(report(c, { ...sample(7), jobs: [] }), now);
  assert.equal(await deliver(log, "notify", route, fake, now), 0);
  log.record(report(c, sample(7)), now + 1);
  assert.equal(await deliver(log, "notify", route, fake, now + 1), 1);
  assert.equal(await deliver(log, "notify", route, fake, now + 1), 0);
  assert.equal(bodies.length, 1);
  assert.deepEqual(JSON.parse(bodies[0] ?? "").allowed_mentions, { parse: [] });
  assert.doesNotMatch(bodies[0] ?? "", /zero totals|Run 42/);
});

test("a changed failure sends a fresh alert even when the count stays the same; uncertain sends are not retried", async (t) => {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  const log = journal(db, c);
  const data = sample(7);
  log.record(report(c, data), now);
  await assert.rejects(
    deliver(
      log,
      "notify",
      env(),
      async () => {
        throw Error("no response");
      },
      now,
    ),
  );
  const fake = async () => Response.json({ ok: true });
  assert.equal(await deliver(log, "notify", env(), fake, now), 0);
  for (const job of data.jobs) job.run_id++;
  log.record(report(c, data), now + 1);
  assert.equal(await deliver(log, "notify", env(), fake, now + 1), 1);
});
test("the digest reports weekly totals once per UTC day and ignores bot and edited Discord messages", async (t) => {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  const policy = configure({ ...c, recipes: ["weekly"], notify: "digest" });
  const log = journal(db, policy);
  log.record(report(policy, sample(7)), now);
  const channel = "123456789012345678",
    user = "223456789012345678";
  const route = env({ provider: "discord", channel, users: [user], repoId: 7 });
  const msg = {
    author: { id: user },
    content: "!hexybot status",
    id: "323456789012345678",
    timestamp: new Date(now).toISOString(),
  };
  const posts: string[] = [];
  const fake: typeof fetch = async (_, init) => {
    if (init?.method === "POST") {
      posts.push(String(init.body));
      return Response.json({ id: "1" });
    }
    return Response.json([
      { ...msg, author: { id: user, bot: true }, id: "423456789012345678" },
      { ...msg, edited_timestamp: msg.timestamp, id: "523456789012345678" },
      msg,
    ]);
  };
  assert.equal(await deliver(log, "notify", route, fake, now), 1);
  assert.equal(await deliver(log, "notify", route, fake, now), 0);
  assert.equal(await deliver(log, "chat", route, fake, now), 1);
  assert.match(posts.join(" "), /1 merged.*1 open PR/);
});

test("Mattermost recipe chat reports digests and answers allowlisted status queries in thread", async (t) => {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  const policy = configure({ ...c, recipes: ["weekly"], notify: "digest" });
  const log = journal(db, policy);
  log.record(report(policy, sample(7)), now);
  const channel = "mmchannel123456";
  const user = "mmuser123456";
  const route = env({
    provider: "mattermost",
    origin: "https://chat.example.test",
    channel,
    users: [user],
    repoId: 7,
  });
  const posted: Record<string, unknown>[] = [];
  const fake: typeof fetch = async (url, init) => {
    const parsed = new URL(String(url));
    assert.equal(parsed.origin, "https://chat.example.test");
    if (init?.method === "POST") {
      assert.equal(parsed.pathname, "/api/v4/posts");
      posted.push(JSON.parse(String(init.body)) as Record<string, unknown>);
      return Response.json({ id: "reply1", channel_id: channel });
    }
    assert.equal(parsed.pathname, `/api/v4/channels/${channel}/posts`);
    assert.equal(parsed.searchParams.get("skipFetchThreads"), "true");
    return Response.json({
      order: ["pbot", "pedit", "pvalid"],
      posts: {
        pbot: {
          id: "pbot",
          user_id: user,
          message: "!hexybot status",
          create_at: now,
          delete_at: 0,
          edit_at: 0,
          props: { from_bot: "true" },
        },
        pedit: {
          id: "pedit",
          user_id: user,
          message: "!hexybot status",
          create_at: now,
          delete_at: 0,
          edit_at: now + 1,
        },
        pvalid: {
          id: "pvalid",
          user_id: user,
          message: "!hexybot status",
          create_at: now,
          delete_at: 0,
          edit_at: 0,
          root_id: "root1",
        },
      },
    });
  };
  assert.equal(await deliver(log, "notify", route, fake, now), 1);
  assert.equal(await deliver(log, "notify", route, fake, now), 0);
  assert.equal(await deliver(log, "chat", route, fake, now), 1);
  assert.equal(posted.length, 2);
  assert.equal(posted[1]?.root_id, "root1");
  assert.match(String(posted[1]?.message ?? ""), /1 merged.*1 open PR/);
});
