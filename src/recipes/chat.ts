import type { DatabaseSync } from "node:sqlite";
import { https } from "../connectors/http.ts";
import { digest } from "../core.ts";
import { object, requireValue as ok } from "../github/rest.ts";
import { type Config, catalog, type Recipe, type Report } from "./index.ts";

type Count = {
  fingerprint: string;
  totals?: { merged: number; pulls: number; issues: number };
  id: Recipe;
  count: number;
  incomplete: boolean;
};
const day = 86400000;

export function journal(db: DatabaseSync, c: Config) {
  const scope = digest(c);
  db.exec(`CREATE TABLE IF NOT EXISTS recipe_runs(scope TEXT,at INTEGER,counts TEXT);
 CREATE INDEX IF NOT EXISTS recipe_history ON recipe_runs(scope,at);
 CREATE TABLE IF NOT EXISTS recipe_receipts(id TEXT PRIMARY KEY,at INTEGER);`);
  return {
    config: c,
    record(result: Report, at = Date.now()) {
      ok(result.repoId === c.repoId && result.repo === c.repo);
      const counts = result.sections.map((s) => ({
        id: s.id,
        count: s.items.length,
        totals: s.totals,
        fingerprint: digest(s.items),
        incomplete: s.incomplete,
      }));
      db.prepare("INSERT INTO recipe_runs VALUES (?,?,?)").run(scope, at, JSON.stringify(counts));
      db.prepare(
        "DELETE FROM recipe_runs WHERE scope=? AND rowid NOT IN (SELECT rowid FROM recipe_runs WHERE scope=? ORDER BY at DESC,rowid DESC LIMIT 100)",
      ).run(scope, scope);
    },
    history() {
      return db
        .prepare(
          "SELECT at,counts FROM recipe_runs WHERE scope=? ORDER BY at DESC,rowid DESC LIMIT 100",
        )
        .all(scope)
        .map((row) => ({ at: Number(row.at), counts: JSON.parse(String(row.counts)) as Count[] }));
    },
    reserve(key: unknown, at: number) {
      db.prepare("DELETE FROM recipe_receipts WHERE at<?").run(at - 2 * day);
      return (
        db
          .prepare("INSERT OR IGNORE INTO recipe_receipts VALUES (?,?)")
          .run(digest([scope, key]), at).changes === 1
      );
    },
  };
}

export async function deliver(
  log: ReturnType<typeof journal>,
  mode: "chat" | "notify",
  env: NodeJS.ProcessEnv,
  request = fetch,
  now = Date.now(),
) {
  const { config } = log;
  const { repoId, provider, channel, users, origin } = object(
    JSON.parse(env.HEXYBOT_RECIPE_CHAT ?? "{}"),
  );
  const token = env.HEXYBOT_RECIPE_TOKEN;
  const slack = provider === "slack";
  const mattermost = provider === "mattermost";
  ok(repoId === config.repoId && token?.trim() && (slack || mattermost || provider === "discord"));
  const mmOrigin = mattermost ? https(origin).origin : "";
  if (mattermost) ok(origin === mmOrigin);
  ok(
    typeof channel === "string" &&
      (slack ? /^[CG][A-Z0-9]{4,30}$/ : mattermost ? /^[a-z0-9]{10,64}$/ : /^\d{17,20}$/).test(
        channel,
      ),
  );
  ok(
    Array.isArray(users) &&
      users.length <= 50 &&
      users.every(
        (u) =>
          typeof u === "string" &&
          (slack ? /^U[A-Z0-9]{4,30}$/ : mattermost ? /^[a-z0-9]{10,64}$/ : /^\d{17,20}$/).test(u),
      ),
  );
  const last = log.history()[0];
  if (!last || last.at > now || now - last.at >= day) return 0;
  const discord = `https://discord.com/api/v10/channels/${channel}/messages`;
  async function api(url: string, body?: object) {
    const response = await request(url, {
      method: body ? "POST" : "GET",
      redirect: "error",
      signal: AbortSignal.timeout(8000),
      headers: {
        Authorization: (slack || mattermost ? "Bearer " : "Bot ") + token,
        ...(body ? { "Content-Type": "application/json" } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    ok(response.ok);
    ok(response.body);
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        size += value.length;
        ok(size <= 512000);
        chunks.push(value);
      }
    } finally {
      void reader.cancel().catch(() => {});
    }
    const result = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (slack) ok(object(result).ok === true);
    return result;
  }
  const format = (counts: Count[]) => {
    const lines = counts.map(({ id, count, incomplete, totals }) => {
      ok(config.recipes.includes(id) && Number.isSafeInteger(count) && count >= 0 && count <= 100);
      let detail = `${count} ${count === 1 ? "item" : "items"}`;
      if (id === "weekly" && totals) {
        const { merged, pulls, issues } = totals;
        ok([merged, pulls, issues].every((n) => Number.isSafeInteger(n) && n >= 0 && n <= 1000));
        detail = `${merged} merged in ${config.days} days · ${pulls} open PRs · ${issues} open issues`;
      }
      return `${catalog[id].name} · ${detail}${incomplete ? " · partial" : ""}`;
    });
    return `HexyBot · repository ${repoId} · ${new Date(last.at).toISOString()}\n${lines.join("\n")}`;
  };
  let sent = 0;
  async function send(key: unknown, counts: Count[], thread?: string) {
    const text = format(counts);
    // Reserve before sending. An uncertain result must not trigger a second post.
    if (!log.reserve([provider, channel, key], now)) return;
    if (slack)
      await api("https://slack.com/api/chat.postMessage", {
        channel,
        text,
        thread_ts: thread,
        mrkdwn: false,
        unfurl_links: false,
        unfurl_media: false,
      });
    else if (mattermost)
      await api(`${mmOrigin}/api/v4/posts`, {
        channel_id: channel,
        message: text,
        ...(thread ? { root_id: thread } : {}),
      });
    else
      await api(discord, {
        content: text,
        allowed_mentions: { parse: [] },
        ...(thread ? { message_reference: { message_id: thread } } : {}),
      });
    sent++;
  }
  if (mode === "notify") {
    if (config.notify === "off") return 0;
    const counts =
      config.notify === "digest"
        ? last.counts
        : last.counts.filter(
            (x) => x.incomplete || (x.count && x.id !== "release" && x.id !== "weekly"),
          );
    if (counts.length)
      await send(
        ["notify", Math.floor(now / day), config.notify === "digest" ? null : counts],
        counts,
      );
    return sent;
  }
  if (mattermost) {
    const result = object(
      await api(`${mmOrigin}/api/v4/channels/${channel}/posts?per_page=15&skipFetchThreads=true`),
    );
    const order = result.order;
    const posts = object(result.posts);
    ok(Array.isArray(order) && order.length <= 15);
    for (const pid of order) {
      if (typeof pid !== "string" || !Object.hasOwn(posts, pid)) continue;
      const post = object(posts[pid]);
      const props =
        post.props && typeof post.props === "object" && !Array.isArray(post.props)
          ? (post.props as Record<string, unknown>)
          : undefined;
      if (
        post.delete_at !== 0 ||
        post.edit_at !== 0 ||
        props?.from_bot === "true" ||
        props?.from_webhook === "true"
      )
        continue;
      const authorId = post.user_id;
      if (typeof authorId !== "string" || !users.includes(authorId)) continue;
      const text = post.message;
      const at = Number(post.create_at);
      if (typeof text !== "string" || !Number.isFinite(at) || at > now || now - at > 600000)
        continue;
      const key = /^!hexybot (status|[a-z]+)$/.exec(text)?.[1];
      const counts = last.counts.filter((r) => key === "status" || key === r.id);
      const root = typeof post.root_id === "string" && post.root_id ? post.root_id : pid;
      if (counts.length) await send(["reply", pid], counts, root);
      if (sent >= 3) break;
    }
    return sent;
  }
  const result = await api(
    slack
      ? `https://slack.com/api/conversations.history?channel=${channel}&limit=15`
      : `${discord}?limit=15`,
  );
  const messages = slack ? object(result).messages : result;
  ok(Array.isArray(messages) && messages.length <= 15);
  for (const row of messages) {
    const message = object(row);
    if (
      message.bot_id ||
      message.edited ||
      message.subtype ||
      message.edited_timestamp ||
      message.webhook_id
    )
      continue;
    const author = slack ? message : object(message.author);
    if (author.bot || !users.includes(slack ? author.user : author.id)) continue;
    const text = slack ? message.text : message.content;
    const id = slack ? message.ts : message.id;
    if (
      typeof text !== "string" ||
      typeof id !== "string" ||
      !(slack ? /^\d{10}\.\d{1,6}$/ : /^\d{17,20}$/).test(id)
    )
      continue;
    const at = slack ? Number(id) * 1000 : Date.parse(String(message.timestamp));
    if (!Number.isFinite(at) || at > now || now - at > 600000) continue;
    const key = /^!hexybot (status|[a-z]+)$/.exec(text)?.[1];
    const counts = last.counts.filter((r) => key === "status" || key === r.id);
    if (counts.length) await send(["reply", id], counts, id);
    if (sent >= 3) break;
  }
  return sent;
}
