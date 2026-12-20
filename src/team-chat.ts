import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import type { IncomingHttpHeaders } from "node:http";
import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { https, id, json, limit, record, secret, send, string } from "./connectors/http.ts";
import { digest } from "./core.ts";
import { requireValue as ok } from "./github/rest.ts";
import { checkPublication } from "./security-scan.ts";
import { linearDesk } from "./team-linear.ts";

const key = z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/);
const role = z.enum(["owner", "qa", "designer", "graphics", "developer", "manager"]);
const common = {
  workspace: key,
  channel: key,
  bot: key,
  members: z.record(key, role),
  contacts: z.partialRecord(role, key).optional(),
  linear: z.strictObject({
    organization: key,
    team: key,
    project: key,
    create: z.boolean().default(false),
  }),
};
const settings = z.discriminatedUnion("provider", [
  z.strictObject({ ...common, provider: z.literal("slack"), app: key }),
  z.strictObject({ ...common, provider: z.literal("mattermost"), origin: z.string() }),
]);
type Role = z.infer<typeof role>;
type Note = { role: Role; text: string };
type Discussion = {
  title: string;
  criteria: string[];
  notes: Note[];
  issue?: string;
  identifier?: string;
  state?: string;
  assigned?: Role;
  paused?: boolean;
  build?: string;
  passed?: number[];
  requested?: string;
  reviewers?: Record<number, string>;
  failed?: boolean;
  rejected?: string[];
};
type Message = { grant: string; user: string; root: string; post: string; command: string };
function same(a: string, b: string) {
  const bytes = Buffer.from(a),
    other = Buffer.from(b);
  ok(bytes.length === other.length && timingSafeEqual(bytes, other));
}
function timestamp(value: unknown) {
  const ts = string(value);
  ok(/^\d{1,16}\.\d{6}$/.test(ts));
  return ts;
}
function summary(d: Discussion) {
  const count = d.criteria.length;
  const passed = d.passed?.length ?? 0;
  const phase = d.paused
    ? "Paused"
    : d.failed
      ? "QA failed"
      : count && count === passed
        ? "QA passed"
        : d.build
          ? "Awaiting QA"
          : count
            ? "Scoped"
            : "Needs acceptance criteria";
  return [
    d.identifier ?? "Local draft",
    d.state && `Linear ${d.state}`,
    d.state === "completed" && count && count !== passed
      ? "Tracker closed before QA acceptance"
      : undefined,
    d.build && `Build ${d.build}`,
    phase,
    d.assigned && `Next: ${d.assigned}`,
    `${passed}/${count} criteria verified`,
    `${d.notes.length} notes`,
  ]
    .filter(Boolean)
    .join(" · ");
}
const help =
  "Use hexy scope <title>, criterion <expected result>, note <detail>, plan, assign <role>, create, attach <UUID>, status, pause, resume, build <revision>, pass <number> <revision> or fail <number> <revision>.";
function chatTenant(c: z.infer<typeof settings>) {
  const origin = c.provider === "mattermost" ? https(c.origin).origin : "https://slack.com";
  return digest([
    c.provider,
    origin,
    c.workspace,
    c.channel,
    c.bot,
    c.provider === "slack" ? c.app : null,
    c.linear.organization,
    c.linear.team,
    c.linear.project,
  ]);
}

function description(d: Discussion) {
  return [
    "Acceptance criteria",
    ...d.criteria.map((v, i) => i + 1 + ". " + v),
    ...d.notes.map((n) => n.role + " — " + n.text),
  ].join("\n");
}

export type Acceptance = {
  organization: string;
  team: string;
  project: string;
  issue: string;
  build: string;
  scopeHash: string;
};
export function chatAccepted(db: DatabaseSync, input: unknown, ticket: Acceptance) {
  const c = settings.parse(input);
  if (
    c.linear.organization !== ticket.organization ||
    c.linear.team !== ticket.team ||
    c.linear.project !== ticket.project
  )
    return false;
  const tenant = chatTenant(c);
  // A queued retest may revoke a prior pass. Hold completion until the
  // inbox settles, including deliveries held for operator inspection.
  const rows = db
    .prepare(`SELECT data FROM team_threads WHERE tenant=? AND json_extract(data,'$.issue')=?
 AND json_array_length(data,'$.criteria')>0
 AND NOT EXISTS(SELECT 1 FROM team_events WHERE tenant=? AND payload IS NOT NULL
 AND (?='mattermost' OR json_extract(payload,'$.root')=team_threads.root)) LIMIT 2`)
    .all(tenant, ticket.issue, tenant, c.provider);
  if (rows.length !== 1) return false;
  const d: Discussion = JSON.parse(String(rows[0]?.data));
  return (
    !!d.identifier &&
    d.build === ticket.build &&
    !d.failed &&
    !d.paused &&
    d.criteria.length > 0 &&
    digest([d.title, description(d)]) === ticket.scopeHash &&
    d.criteria.every((_, idx) => {
      const user = d.reviewers?.[idx + 1];
      return (
        !!user &&
        user !== c.bot &&
        Object.hasOwn(c.members, user) &&
        c.members[user] === "qa" &&
        d.passed?.includes(idx + 1)
      );
    })
  );
}

export function teamChat(
  db: DatabaseSync,
  input: unknown,
  env: NodeJS.ProcessEnv,
  request: typeof fetch,
  requestQA?: (ticket: Omit<Acceptance, "build">) => string | undefined,
) {
  const c = settings.parse(input);
  const signing = secret(env, "CHAT_SIGNING"),
    token = secret(env, "CHAT_TOKEN");
  const origin = c.provider === "mattermost" ? https(c.origin).origin : "https://slack.com";
  if (c.provider === "mattermost") ok(c.origin === origin);
  const desk = linearDesk(c.linear, env, request);
  const tenant = chatTenant(c);
  const member = (user: string) => {
    ok(user !== c.bot && Object.hasOwn(c.members, user));
    return role.parse(c.members[user]);
  };
  const grant = (user: string) => digest([member(user), c.linear.create]);
  db.exec(`CREATE TABLE IF NOT EXISTS team_events (
 seq INTEGER PRIMARY KEY, tenant TEXT, receipt TEXT, payload TEXT, response TEXT, retries INTEGER DEFAULT 0, UNIQUE(tenant,receipt));
 CREATE TABLE IF NOT EXISTS team_threads (tenant TEXT, root TEXT, data TEXT, checked INTEGER DEFAULT 0, PRIMARY KEY(tenant,root));`);
  function receive(raw: string, headers: IncomingHttpHeaders) {
    ok(Buffer.byteLength(raw) <= limit);
    let user: string, post: string, root: string, receipt: string, text: string;
    if (c.provider === "slack") {
      const stamp = string(headers["x-slack-request-timestamp"]);
      ok(/^\d{10}$/.test(stamp) && Math.abs(Date.now() / 1000 - Number(stamp)) <= 300);
      same(
        string(headers["x-slack-signature"]),
        `v0=${createHmac("sha256", signing).update(`v0:${stamp}:${raw}`).digest("hex")}`,
      );
      const body = record(JSON.parse(raw));
      if (body.type === "url_verification") return { challenge: string(body.challenge) };
      ok(
        body.type === "event_callback" &&
          body.team_id === c.workspace &&
          body.api_app_id === c.app &&
          body.is_ext_shared_channel !== true,
      );
      const e = record(body.event);
      ok(e.channel === c.channel);
      if (
        e.bot_id ||
        e.subtype ||
        e.user === c.bot ||
        !["message", "app_mention"].includes(String(e.type))
      )
        return {};
      user = id(e.user);
      post = timestamp(e.ts);
      root = timestamp(e.thread_ts ?? post);
      receipt = post;
      text = string(e.text);
      if (text.startsWith(`<@${c.bot}>`)) text = `hexy ${text.slice(c.bot.length + 3).trim()}`;
    } else {
      const body = record(
        raw.trimStart().startsWith("{")
          ? JSON.parse(raw)
          : Object.fromEntries(new URLSearchParams(raw)),
      );
      same(string(body.token), signing);
      ok(body.team_id === c.workspace && body.channel_id === c.channel);
      if (body.user_id === c.bot) return {};
      user = id(body.user_id);
      post = id(body.post_id);
      receipt = post;
      root = post;
      text = string(body.text);
    }
    if (!/^hexy\s/i.test(text)) return {};
    const command = text.slice(5).trim();
    ok(command.length > 0 && command.length <= 1200 && !/[\p{Cc}\p{Cf}]/u.test(command));
    checkPublication(command, signing, token, env.CHAT_LINEAR);
    db.prepare("INSERT OR IGNORE INTO team_events(tenant,receipt,payload) VALUES(?,?,?)").run(
      tenant,
      receipt,
      JSON.stringify({ user, root, post, command, grant: grant(user) }),
    );
    return {};
  }
  async function api(path: string, body?: object) {
    return record(
      await json(
        await send(request, origin + path, {
          method: body ? "POST" : "GET",
          headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
          body: body ? JSON.stringify(body) : undefined,
        }),
      ),
    );
  }
  async function reply(root: string, message: string, route?: Role) {
    const contact = route && c.contacts?.[route];
    let mention = "";
    if (
      contact &&
      Object.hasOwn(c.members, contact) &&
      contact !== c.bot &&
      c.members[contact] === route
    ) {
      if (c.provider === "slack") {
        if (/^[UW][A-Z0-9]+$/.test(contact)) mention = `<@${contact}> `;
      } else {
        const profile = await api(`/api/v4/users/${contact}`);
        const username = profile.username;
        if (
          profile.id === contact &&
          profile.delete_at === 0 &&
          typeof username === "string" &&
          /^[a-z0-9][a-z0-9._-]{0,63}$/.test(username) &&
          !["all", "here", "channel", "everyone"].includes(username)
        )
          mention = `@${username} `;
      }
    }
    if (mention) message = mention + message;
    if (c.provider === "slack") {
      const result = await api("/api/chat.postMessage", {
        channel: c.channel,
        thread_ts: root,
        text: message,
        mrkdwn: !!mention,
        unfurl_links: false,
        unfurl_media: false,
      });
      ok(result.ok === true && result.channel === c.channel && timestamp(result.ts));
    } else {
      const result = await api("/api/v4/posts", { channel_id: c.channel, root_id: root, message });
      ok(result.channel_id === c.channel && id(result.id));
    }
  }
  function read(root: string): Discussion | undefined {
    const row = db
      .prepare("SELECT data FROM team_threads WHERE tenant=? AND root=?")
      .get(tenant, root);
    return row ? JSON.parse(String(row.data)) : undefined;
  }
  function save(root: string, d: Discussion) {
    db.prepare(
      "INSERT INTO team_threads(tenant,root,data) VALUES(?,?,?) ON CONFLICT(tenant,root) DO UPDATE SET data=excluded.data",
    ).run(tenant, root, JSON.stringify(d));
  }
  async function act(m: Message, d: Discussion | undefined) {
    const who = member(m.user);
    const admin = who === "owner" || who === "manager";
    const match = /^(\w+)(?:\s+(.+))?$/.exec(m.command);
    if (!match) return help;
    const verb = match[1]?.toLowerCase(),
      arg = match[2]?.trim() ?? "";
    if (verb === "scope" && !d && arg && arg.length <= 180) {
      d = { title: arg, criteria: [], notes: [] };
      save(m.root, d);
      return "Draft started. What should users see? Add one hexy criterion per expected result, then ask the owner or manager to create the issue.";
    }
    if (verb === "attach" && !d && admin && z.uuid().safeParse(arg).success) {
      const issue = await desk.lookup(arg);
      if (!issue) return "No matching issue in this project.";
      d = { title: "Attached issue", criteria: [], notes: [], issue: arg, ...issue };
      save(m.root, d);
      return summary(d);
    }
    if (!d) return help;
    if (verb === "plan" && !arg) {
      // Never echo live mentions, markup or links from the original thread.
      const preview = [
        d.title,
        ...d.criteria.map((v, i) => `${i + 1}. ${v}`),
        ...d.notes.map((n) => `${n.role} — ${n.text}`),
      ]
        .join("\n")
        .replace(/https?:\/\/\S+/gi, "[link]")
        .replace(/[^\p{L}\p{N} ,.!?\n—-]/gu, " ");
      return `${summary(d)}\n${Array.from(preview).slice(0, 3000).join("")}`;
    }
    if (verb === "status" && !arg) {
      if (d.issue) {
        const found = await desk.lookup(d.issue);
        if (!found) return "Issue unavailable in this project.";
        Object.assign(d, found);
      }
    } else if (verb === "criterion" && arg && !d.issue && d.criteria.length < 20) {
      if (
        d.criteria.join("").length + d.notes.map((n) => n.text).join("").length + arg.length >
        10000
      )
        return "Draft full. Split this work into a new thread.";
      if (!d.criteria.includes(arg)) d.criteria.push(arg);
      d.build = undefined;
      d.passed = [];
      d.reviewers = {};
    } else if (verb === "note" && arg && !d.issue && d.notes.length < 20) {
      if (
        d.criteria.join("").length + d.notes.map((n) => n.text).join("").length + arg.length >
        10000
      )
        return "Draft full. Split this work into a new thread.";
      if (!d.notes.some((n) => n.role === who && n.text === arg))
        d.notes.push({ role: who, text: arg });
    } else if (verb === "assign" && admin && role.safeParse(arg).success) {
      d.assigned = role.parse(arg);
    } else if ((verb === "pause" || verb === "resume") && admin && !arg) {
      d.paused = verb === "pause";
    } else if (
      verb === "create" &&
      !arg &&
      admin &&
      c.linear.create &&
      !d.paused &&
      d.criteria.length
    ) {
      if (!d.issue) {
        d.issue = randomUUID();
        save(m.root, d);
      }
      const issue =
        (await desk.lookup(d.issue)) ?? (await desk.create(d.issue, d.title, description(d)));
      Object.assign(d, issue);
    } else if (
      verb === "build" &&
      (who === "developer" || admin) &&
      d.identifier &&
      !d.paused &&
      d.criteria.length &&
      /^[a-f0-9]{40}$/.test(arg)
    ) {
      if (d.rejected?.includes(arg)) return "A failed retest needs a new build.";
      if (d.build !== arg) {
        d.build = arg;
        d.passed = [];
        d.reviewers = {};
        d.failed = false;
      }
    } else if ((verb === "pass" || verb === "fail") && who === "qa" && d.build && !d.paused) {
      const [num, sha, ...rest] = arg.split(" ");
      const i = Number(num);
      if (rest.length || sha !== d.build || !Number.isInteger(i) || i < 1 || i > d.criteria.length)
        return "Check the criterion number and current build.";
      if (verb === "fail") {
        d.failed = true;
        d.rejected = [...new Set([...(d.rejected ?? []), d.build])];
        d.passed = [];
        d.reviewers = {};
        d.assigned = "developer";
      } else if (!d.failed) {
        d.passed = [...new Set([...(d.passed ?? []), i])];
        d.reviewers = { ...d.reviewers, [i]: m.user };
      } else return "A failed retest needs a new build.";
    } else return `Unavailable for this role or stage. ${help}`;
    save(m.root, d);
    if (verb === "fail")
      return `Handoff to developer. Criterion ${Number(arg.split(" ")[0])} failed. Investigate before submitting a new build.\n${summary(d)}`;
    return verb === "assign"
      ? `Handoff to ${d.assigned}. Review hexy plan in this thread.\n${summary(d)}`
      : summary(d);
  }
  let busy = false;
  async function drain() {
    if (busy) return;
    busy = true;
    try {
      const rows = db
        .prepare(
          "SELECT seq,payload,response,retries FROM team_events WHERE tenant=? AND payload IS NOT NULL AND retries<5 ORDER BY seq LIMIT 50",
        )
        .all(tenant);
      for (const row of rows) {
        const m: Message = JSON.parse(String(row.payload));
        try {
          if (!Object.hasOwn(c.members, m.user) || grant(m.user) !== m.grant) {
            db.prepare(
              "UPDATE team_events SET payload=NULL,response=NULL,retries=-1 WHERE seq=?",
            ).run(Number(row.seq));
            console.warn("Team chat grant changed. Request cancelled.", Number(row.seq));
            continue;
          }
          if (c.provider === "mattermost") {
            const p = await api(`/api/v4/posts/${m.post}`);
            ok(
              p.id === m.post &&
                p.user_id === m.user &&
                p.channel_id === c.channel &&
                p.delete_at === 0 &&
                /^hexy\s/i.test(string(p.message)) &&
                string(p.message).slice(5).trim() === m.command,
            );
            m.root = p.root_id ? id(p.root_id) : m.post;
          }
          const response =
            row.response === null ? await act(m, read(m.root)) : string(row.response);
          db.prepare("UPDATE team_events SET response=? WHERE seq=?").run(
            response,
            Number(row.seq),
          );
          const handoff = role.safeParse(/^Handoff to (\w+)\./.exec(response)?.[1]);
          await reply(m.root, response, handoff.success ? handoff.data : undefined);
          db.prepare("UPDATE team_events SET payload=NULL,response=NULL WHERE seq=?").run(
            Number(row.seq),
          );
        } catch {
          db.prepare("UPDATE team_events SET retries=retries+1 WHERE seq=?").run(Number(row.seq));
          if (Number(row.retries) < 4) break;
          console.error(
            "Team chat request held after five attempts. Check delivery before retrying.",
            Number(row.seq),
          );
        }
      }
    } finally {
      busy = false;
    }
  }
  async function poll() {
    if (busy) return;
    busy = true;
    try {
      for (const row of db
        .prepare(
          "SELECT root FROM team_threads WHERE tenant=? AND json_extract(data,'$.identifier') IS NOT NULL ORDER BY checked,rowid LIMIT 20",
        )
        .all(tenant)) {
        const root = String(row.root),
          d = read(root);
        db.prepare("UPDATE team_threads SET checked=? WHERE tenant=? AND root=?").run(
          Date.now(),
          tenant,
          root,
        );
        if (!d?.issue || d.paused) continue;
        try {
          const found = await desk.lookup(d.issue);
          if (found && found.state !== d.state) {
            Object.assign(d, found);
            await reply(root, summary(d));
            save(root, d);
          }
          if (
            found &&
            requestQA &&
            d.criteria.length &&
            found.state !== "completed" &&
            found.state !== "canceled"
          ) {
            const revision = requestQA({
              organization: c.linear.organization,
              team: c.linear.team,
              project: c.linear.project,
              issue: d.issue,
              scopeHash: digest([d.title, description(d)]),
            });
            if (revision && revision !== d.requested) {
              ok(/^[0-9a-f]{40}$/.test(revision));
              await reply(
                root,
                `QA requested for merged commit ${revision}. Confirm an installable build contains it, then use hexy build ${revision} and retest each criterion in hexy plan.`,
                "qa",
              );
              d.requested = revision;
              save(root, d);
            }
          }
        } catch {
          console.error("Team chat could not refresh a linked issue.");
        }
      }
    } finally {
      busy = false;
    }
  }
  return { receive, drain, poll };
}
