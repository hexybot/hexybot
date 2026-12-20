import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import type { IncomingHttpHeaders } from "node:http";
import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { https, id, json, limit, record, secret, send, string } from "./connectors/http.ts";
import { digest } from "./core.ts";
import { requireValue as ok } from "./github/rest.ts";
import type { Personality } from "./personality.ts";
import type { Engine } from "./review.ts";
import { checkPublication } from "./security-scan.ts";
import {
  discoverRepoScope,
  formatProposalReply,
  type RepoTarget,
  type ScopingProposal,
  scopeConversation,
} from "./team-chat-ai.ts";
import {
  type ActionCommand,
  type CardAction,
  type MattermostPostedEvent,
  parseMattermostAction,
  parseSlackInteraction,
  parseSlackSlashCommand,
  renderMattermostAttachments,
  renderSlackBlocks,
  renderSlackHomeView,
  type StatusCard,
} from "./team-chat-transports.ts";
import { type LinearIssueInfo, linearDesk, parseLinearRef } from "./team-linear.ts";
import { parsePlanRef, planDesk } from "./team-plan.ts";

const key = z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/);
const envName = z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,127}$/);
const role = z.enum(["owner", "qa", "designer", "graphics", "developer", "manager"]);
const personalitySchema = z.enum(["friendly", "concise", "professional", "direct", "mentor"]);
const sha40 = /^[a-f0-9]{40}$/;
const buildLabelPattern = /^[A-Za-z0-9._-]{1,64}$/;
const ghPullPattern = /^https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/pull\/([1-9]\d*)$/;

const common = {
  workspace: key,
  channel: key,
  channels: z.array(key).max(32).optional(),
  bot: key,
  members: z.record(key, role),
  contacts: z.partialRecord(role, key).optional(),
  audience: z.enum(["private", "restricted"]).optional(),
  editableCard: z.boolean().optional(),
  reactions: z.boolean().optional(),
  signingEnv: envName.optional(),
  tokenEnv: envName.optional(),
  scheduledDigest: z
    .strictObject({
      hourUtc: z.number().int().min(0).max(23),
      daysOfWeek: z.array(z.number().int().min(0).max(6)).min(1).max(7).optional(),
      channel: key.optional(),
    })
    .optional(),
  nudges: z
    .strictObject({
      staleHours: z.number().min(1).max(720),
      maxNudges: z.number().int().min(1).max(10).default(3),
      quietStartUtc: z.number().int().min(0).max(23).optional(),
      quietEndUtc: z.number().int().min(0).max(23).optional(),
    })
    .optional(),
  ai: z
    .strictObject({
      enabled: z.boolean().default(false),
      personality: personalitySchema.optional(),
      naturalLanguage: z.boolean().default(true),
    })
    .optional(),
  linear: z
    .strictObject({
      organization: key,
      team: key,
      project: key,
      create: z.boolean().default(false),
      authorize: z.boolean().default(false),
      executeLabel: key.optional(),
      commentSync: z.boolean().default(false),
      linearEnv: envName.optional(),
    })
    .optional(),
  plan: z
    .strictObject({
      endpoint: z.string(),
      tenant: key,
      project: key,
      defaultColumn: key.optional(),
      create: z.boolean().default(false),
      authorize: z.boolean().default(false),
      executeLabel: key.optional(),
      commentSync: z.boolean().default(false),
      tokenEnv: envName.optional(),
    })
    .optional(),
};

const channelSettings = z.discriminatedUnion("provider", [
  z.strictObject({
    ...common,
    provider: z.literal("slack"),
    app: key,
    appTokenEnv: envName.optional(),
    socketMode: z.boolean().optional(),
  }),
  z.strictObject({
    ...common,
    provider: z.literal("mattermost"),
    origin: z.string(),
    botUsername: z
      .string()
      .regex(/^[a-z0-9][a-z0-9._-]{0,63}$/)
      .optional(),
    actionUrl: z.string().optional(),
    websocket: z.boolean().optional(),
    allowDirectMessages: z.boolean().optional(),
  }),
]);

const hubSettings = z.strictObject({
  channels: z.array(channelSettings).min(1).max(32),
  github: z.strictObject({ tokenEnv: envName.optional() }).optional(),
  repos: z
    .array(
      z.strictObject({
        name: key,
        path: z.string().min(1).max(512),
        ref: z.string().min(1).max(128).optional(),
        commit: z.string().optional(),
        areas: z.unknown(),
      }),
    )
    .max(16)
    .optional(),
});

export type ChannelConfig = z.infer<typeof channelSettings>;
export type HubConfig = z.infer<typeof hubSettings>;

type Role = z.infer<typeof role>;
type Note = { role: Role; text: string };
type Attachment = {
  id: string;
  name: string;
  mimetype?: string;
  url?: string;
  by: string;
  at: number;
};
type DesignRecord = {
  decision: string;
  ref?: string;
  by: string;
  approved?: boolean;
  approvedBy?: string;
  at: number;
};
type AssetRecord = {
  id: number;
  spec: string;
  status: "requested" | "delivered";
  ref?: string;
  by: string;
  deliveredBy?: string;
};
type ClaimRecord = { user: string; scope: string; at: number };
type PullRecord = {
  url: string;
  number: number;
  state?: string;
  checks?: string;
  reviewFindings?: number;
};

type Discussion = {
  title: string;
  criteria: string[];
  notes: Note[];
  attachments?: Attachment[];
  issue?: string;
  identifier?: string;
  url?: string;
  state?: string;
  stateName?: string;
  assignee?: string;
  labels?: string[];
  parent?: string;
  children?: string[];
  assigned?: Role;
  paused?: boolean;
  authorized?: boolean;
  build?: string;
  buildLabel?: string;
  passed?: number[];
  requested?: string;
  requestedPendingBuild?: string;
  reviewers?: Record<number, string>;
  failed?: boolean;
  failReason?: string;
  rejected?: string[];
  design?: DesignRecord;
  assets?: AssetRecord[];
  claims?: ClaimRecord[];
  pr?: PullRecord;
  proposal?: ScopingProposal;
  cardPostId?: string;
  channelId?: string;
  trackerKey?: string;
  scopeVersion?: number;
  updatedAt?: number;
  lastNudgeAt?: number;
  nudgeCount?: number;
};

type Message = {
  grant: string;
  user: string;
  channel: string;
  root: string;
  post: string;
  command: string;
  natural?: boolean;
  source?: "webhook" | "ws" | "action" | "slash" | "home";
  rootResolved?: boolean;
  attachments?: { id: string; name: string; mimetype?: string; url?: string }[];
};

export type QARequestResult =
  string | { sha: string; buildLabel?: string; ready?: boolean } | undefined;

export type TeamChatHooks = {
  engine?: Engine;
  repos?: RepoTarget[];
  inspectPR?: (
    url: string,
  ) => Promise<{ state?: string; checks?: string; reviewFindings?: number } | undefined>;
  resolveBuild?: (label: string) => string | undefined;
  now?: () => number;
  homeSections?: (user: string) => {
    role: string;
    needsMe: string;
    blocked: string;
    active: string;
  };
};

const knownVerbs = new Set([
  "scope",
  "attach",
  "plan",
  "status",
  "criterion",
  "edit",
  "remove",
  "note",
  "assign",
  "pause",
  "resume",
  "create",
  "authorize",
  "split",
  "resync",
  "build",
  "pass",
  "fail",
  "design",
  "design-pass",
  "design-fail",
  "asset",
  "claim",
  "release",
  "pr",
  "apply-proposal",
  "blocked",
  "needs-me",
  "digest",
  "help",
]);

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

function hasUnsafeControl(text: string) {
  // Allow standard whitespace (\n, \r, \t) for multi-line chat messages while blocking other control/format chars.
  return /[\p{Cc}\p{Cf}]/u.test(text.replace(/[\n\r\t]/g, ""));
}

function parseSlackTrigger(
  text: string,
  botId: string,
): { text: string; mentioned: boolean } | undefined {
  const trimmed = text.trim();
  const mentionRe = new RegExp(`^<@${botId}(?:\\|[^\\s>]+)?>[:,]?\\s*([\\s\\S]*)$`);
  const m = mentionRe.exec(trimmed);
  if (m) return { text: m[1]!.trim(), mentioned: true };
  if (/^hexy(?:\s+|$)/i.test(trimmed)) return { text: trimmed.slice(4).trim(), mentioned: false };
  const inlineRe = new RegExp(`<@${botId}(?:\\|[^\\s>]+)?>`);
  if (inlineRe.test(trimmed)) {
    return {
      text: trimmed
        .replace(inlineRe, "")
        .replace(/^[:,]\s*/, "")
        .trim(),
      mentioned: true,
    };
  }
  return undefined;
}

function parseMattermostTrigger(
  text: string,
  botUsername?: string,
  inActiveThread = false,
): { text: string; mentioned: boolean } | undefined {
  const trimmed = text.trim();
  if (/^hexy(?:\s+|$)/i.test(trimmed)) return { text: trimmed.slice(4).trim(), mentioned: false };
  if (botUsername) {
    const mentionRe = new RegExp(`^@${botUsername}[:,]?\\s*([\\s\\S]*)$`, "i");
    const m = mentionRe.exec(trimmed);
    if (m) return { text: m[1]!.trim(), mentioned: true };
    const inlineRe = new RegExp(`(?:^|\\s)@${botUsername}\\b`, "i");
    if (inlineRe.test(trimmed)) {
      return { text: trimmed.replace(inlineRe, "").trim(), mentioned: true };
    }
  }
  if (inActiveThread && trimmed.length > 0) return { text: trimmed, mentioned: false };
  return undefined;
}

function extractNumberedCriteria(desc?: string): string[] {
  if (!desc) return [];
  const criteria: string[] = [];
  for (const line of desc.split("\n")) {
    const m = /^\s*\d+\.\s+(.+)$/.exec(line);
    if (m) {
      const item = m[1]!.trim();
      if (item && item.length <= 400 && criteria.length < 20 && !criteria.includes(item)) {
        criteria.push(item);
      }
    }
  }
  return criteria;
}

function phaseOf(d: Discussion) {
  const count = d.criteria.length;
  const passed = d.passed?.length ?? 0;
  return d.paused
    ? "Paused"
    : d.failed
      ? "QA failed"
      : count && count === passed
        ? "QA passed"
        : d.build
          ? "Awaiting QA"
          : d.requestedPendingBuild
            ? "Waiting on build"
            : d.authorized
              ? "Authorized for HexyBot"
              : count
                ? "Scoped"
                : "Needs acceptance criteria";
}

function summary(d: Discussion, restricted = false, trackerName = "Linear", linkedCount = 0) {
  const count = d.criteria.length;
  const passed = d.passed?.length ?? 0;
  const phase = phaseOf(d);
  const linearLabel = d.stateName
    ? `${trackerName} ${d.stateName}`
    : d.state
      ? `${trackerName} ${d.state}`
      : undefined;
  const buildText = d.buildLabel
    ? `Build ${d.buildLabel} (${d.build?.slice(0, 7)})`
    : d.build
      ? `Build ${d.build}`
      : undefined;
  const prText =
    d.pr && !restricted
      ? `PR #${d.pr.number}${d.pr.checks ? ` (${d.pr.checks})` : ""}`
      : d.pr?.checks
        ? `Checks ${d.pr.checks}`
        : undefined;
  return [
    d.identifier ?? "Local draft",
    linearLabel,
    d.state === "completed" && count && count !== passed
      ? "Tracker closed before QA acceptance"
      : undefined,
    buildText,
    prText,
    phase,
    d.assigned && `Next: ${d.assigned}`,
    d.claims?.length ? `Claimed: ${d.claims.map((cl) => cl.scope).join(", ")}` : undefined,
    linkedCount > 0 ? `Linked threads: ${linkedCount}` : undefined,
    `${passed}/${count} criteria verified`,
    `${d.notes.length} notes`,
  ]
    .filter(Boolean)
    .join(" · ");
}

const help =
  "Use hexy scope <title>, criterion <expected result>, edit criterion <n> <text>, remove criterion <n>, note <detail>, plan, assign <role>, create, attach <ID|URL|UUID>, authorize, split <title>, resync, status, pause, resume, build <label|sha> [sha], pass <n> [build], fail <n> [build] [reason], design <decision> [url], design-pass, design-fail, asset request|deliver <detail>, claim [scope], release, pr <url>, apply-proposal, blocked, needs-me or digest.";

function trackerScope(c: ChannelConfig) {
  ok(Boolean(c.linear) !== Boolean(c.plan));
  if (c.plan) {
    const endpoint = https(c.plan.endpoint);
    return {
      kind: "plan" as const,
      organization: endpoint.origin,
      team: c.plan.tenant,
      project: c.plan.project,
    };
  }
  const lin = c.linear!;
  return {
    kind: "linear" as const,
    organization: lin.organization,
    team: lin.team,
    project: lin.project,
  };
}

function chatTenant(c: ChannelConfig) {
  const origin = c.provider === "mattermost" ? https(c.origin).origin : "https://slack.com";
  const scope = trackerScope(c);
  return digest(
    [
      c.provider,
      origin,
      c.workspace,
      c.channel,
      c.bot,
      c.provider === "slack" ? c.app : null,
      scope.kind === "plan" ? "plan" : undefined,
      scope.organization,
      scope.team,
      scope.project,
    ].filter((v) => v !== undefined),
  );
}

function allowedChannels(c: ChannelConfig): Set<string> {
  return new Set([c.channel, ...(c.channels ?? [])]);
}

function description(d: Discussion) {
  const sections = [
    "Acceptance criteria",
    ...d.criteria.map((v, i) => `${i + 1}. ${v}`),
    ...d.notes.map((n) => `${n.role} — ${n.text}`),
  ];
  if (d.design) {
    sections.push(
      `Design decision (${d.design.approved ? "approved" : "recorded"}) — ${d.design.decision}${d.design.ref ? ` (${d.design.ref})` : ""}`,
    );
  }
  if (d.assets?.length) {
    for (const a of d.assets) {
      sections.push(`Asset #${a.id} [${a.status}] — ${a.spec}${a.ref ? ` (${a.ref})` : ""}`);
    }
  }
  if (d.attachments?.length) {
    sections.push(`Attachments: ${d.attachments.map((a) => a.name).join(", ")}`);
  }
  return sections.join("\n");
}

function buildStatusCard(d: Discussion, restricted: boolean): StatusCard {
  const criteriaText = d.criteria.length
    ? d.criteria
        .map((c, idx) => {
          const done = d.passed?.includes(idx + 1);
          return `${done ? "[x]" : "[ ]"} ${idx + 1}. ${c}`;
        })
        .join("\n")
    : undefined;
  const actions: CardAction[] = [];
  if (!d.issue && d.criteria.length && !d.paused) {
    actions.push({ label: "Create Issue", command: "create", style: "primary" });
  }
  if (d.issue && !d.authorized && !d.paused) {
    actions.push({ label: "Authorize HexyBot", command: "authorize", style: "primary" });
  }
  if (d.build && !d.failed && !d.paused) {
    const nextIdx = d.criteria.findIndex((_, idx) => !d.passed?.includes(idx + 1));
    if (nextIdx >= 0) {
      const ref = d.buildLabel ?? d.build;
      actions.push({
        label: `Pass #${nextIdx + 1}`,
        command: `pass ${nextIdx + 1} ${ref}`,
        style: "primary",
      });
      actions.push({
        label: `Fail #${nextIdx + 1}`,
        command: `fail ${nextIdx + 1} ${ref}`,
        style: "danger",
      });
    }
  }
  actions.push({
    label: d.paused ? "Resume" : "Pause",
    command: d.paused ? "resume" : "pause",
  });
  return {
    title: d.title,
    summary: summary(d, restricted),
    phase: phaseOf(d),
    identifier: d.identifier,
    url: d.url,
    assignee: d.assigned,
    build: d.buildLabel ? `${d.buildLabel} (${d.build?.slice(0, 7)})` : d.build?.slice(0, 12),
    pr: d.pr && !restricted ? d.pr.url : undefined,
    criteriaText,
    actions: actions.slice(0, 5),
  };
}

function parseChannelsInput(input: unknown): ChannelConfig[] {
  const hub = hubSettings.safeParse(input);
  if (hub.success) return hub.data.channels;
  return [channelSettings.parse(input)];
}

export type Acceptance = {
  organization: string;
  team: string;
  project: string;
  issue: string;
  build: string;
  scopeHash: string;
};

function chatAcceptedSingle(db: DatabaseSync, c: ChannelConfig, ticket: Acceptance): boolean {
  const scope = trackerScope(c);
  if (
    scope.organization !== ticket.organization ||
    scope.team !== ticket.team ||
    scope.project !== ticket.project
  )
    return false;
  const tenant = chatTenant(c);
  // A queued retest may revoke a prior pass. Hold completion until the
  // inbox settles, including deliveries held for operator inspection.
  // For Mattermost webhooks without resolved root, block on unresolved channel events;
  // for Slack and root-resolved Mattermost events (WebSocket/actions), scope to the thread.
  const rows = db
    .prepare(`SELECT data FROM team_threads WHERE tenant=? AND json_extract(data,'$.issue')=?
 AND json_array_length(data,'$.criteria')>0
 AND NOT EXISTS(SELECT 1 FROM team_events WHERE tenant=? AND payload IS NOT NULL
 AND ((?='mattermost' AND COALESCE(json_extract(payload,'$.rootResolved'),0)=0) OR json_extract(payload,'$.root')=team_threads.root)) LIMIT 2`)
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

export function chatAccepted(db: DatabaseSync, input: unknown, ticket: Acceptance) {
  const configs = parseChannelsInput(input);
  let matched = 0;
  for (const c of configs) {
    if (chatAcceptedSingle(db, c, ticket)) matched++;
  }
  return matched === 1;
}

function inQuietHours(nowMs: number, start?: number, end?: number) {
  if (start === undefined || end === undefined) return false;
  const hour = new Date(nowMs).getUTCHours();
  return start <= end ? hour >= start && hour < end : hour >= start || hour < end;
}

function initSchema(db: DatabaseSync) {
  db.exec(`CREATE TABLE IF NOT EXISTS team_events (
 seq INTEGER PRIMARY KEY, tenant TEXT, receipt TEXT, payload TEXT, response TEXT, retries INTEGER DEFAULT 0, UNIQUE(tenant,receipt));
 CREATE TABLE IF NOT EXISTS team_threads (tenant TEXT, root TEXT, data TEXT, checked INTEGER DEFAULT 0, PRIMARY KEY(tenant,root));
 CREATE TABLE IF NOT EXISTS team_builds (tenant TEXT, label TEXT, sha TEXT, created_at INTEGER, PRIMARY KEY(tenant,label));
 CREATE TABLE IF NOT EXISTS team_digests (tenant TEXT, slot TEXT, sent_at INTEGER, PRIMARY KEY(tenant,slot));
 CREATE TABLE IF NOT EXISTS team_qa_notified (tracker_key TEXT, issue TEXT, build TEXT, tenant TEXT, notified_at INTEGER, PRIMARY KEY(tracker_key,issue,build));`);
}

export function teamChat(
  db: DatabaseSync,
  input: unknown,
  env: NodeJS.ProcessEnv,
  request: typeof fetch,
  requestQA?: (ticket: Omit<Acceptance, "build">) => QARequestResult,
  hooks?: TeamChatHooks,
) {
  const c = channelSettings.parse(input);
  const scope = trackerScope(c);
  const trackerCfg = c.plan ?? c.linear!;
  const trackerName = c.plan ? "Plan" : "Linear";
  const signing = secret(env, c.signingEnv ?? "CHAT_SIGNING");
  const token = secret(env, c.tokenEnv ?? "CHAT_TOKEN");
  const trackerEnvKey = c.plan
    ? (c.plan.tokenEnv ?? "CHAT_PLAN")
    : (c.linear!.linearEnv ?? "CHAT_LINEAR");
  const trackerSecret = env[trackerEnvKey];
  const origin = c.provider === "mattermost" ? https(c.origin).origin : "https://slack.com";
  if (c.provider === "mattermost") ok(c.origin === origin);
  const desk = c.plan
    ? planDesk(c.plan, env, request)
    : linearDesk(
        c.linear!,
        trackerEnvKey === "CHAT_LINEAR" ? env : { ...env, CHAT_LINEAR: env[trackerEnvKey] },
        request,
      );
  const planOrigin = c.plan ? https(c.plan.endpoint).origin : undefined;
  const tenant = chatTenant(c);
  const trackerKey = digest([scope.kind, scope.organization, scope.team, scope.project]);
  const channels = allowedChannels(c);
  const restricted = c.audience === "restricted";
  const now = hooks?.now ?? (() => Date.now());

  const isMember = (user: string) => user !== c.bot && Object.hasOwn(c.members, user);
  const member = (user: string) => {
    ok(isMember(user));
    return role.parse(c.members[user]);
  };
  const grant = (user: string) =>
    digest([
      member(user),
      trackerCfg.create,
      trackerCfg.authorize,
      trackerCfg.executeLabel ?? null,
    ]);

  initSchema(db);

  function linkedThreadCount(issueId?: string) {
    if (!issueId) return 0;
    return Number(
      db
        .prepare(
          "SELECT count(*) AS n FROM team_threads WHERE tenant!=? AND json_extract(data,'$.issue')=? AND json_extract(data,'$.trackerKey')=?",
        )
        .get(tenant, issueId, trackerKey)?.n ?? 0,
    );
  }

  function formatSummary(d: Discussion) {
    return summary(d, restricted, trackerName, linkedThreadCount(d.issue));
  }

  function registerBuild(label: string, sha: string) {
    ok(buildLabelPattern.test(label) && sha40.test(sha));
    db.prepare(
      "INSERT INTO team_builds(tenant,label,sha,created_at) VALUES(?,?,?,?) ON CONFLICT(tenant,label) DO UPDATE SET sha=excluded.sha,created_at=excluded.created_at",
    ).run(tenant, label, sha, now());
  }

  function resolveBuildSha(ref: string): { sha: string; label?: string } | undefined {
    if (sha40.test(ref)) return { sha: ref };
    const row = db
      .prepare("SELECT sha FROM team_builds WHERE tenant=? AND label=?")
      .get(tenant, ref);
    if (row && sha40.test(String(row.sha))) return { sha: String(row.sha), label: ref };
    const external = hooks?.resolveBuild?.(ref);
    if (external && sha40.test(external)) return { sha: external, label: ref };
    return undefined;
  }

  function enqueue(msg: Omit<Message, "grant">, receipt: string): boolean {
    if (!isMember(msg.user)) return false;
    if (msg.command.length === 0 || msg.command.length > 1200 || hasUnsafeControl(msg.command)) {
      return false;
    }
    checkPublication(msg.command, signing, token, trackerSecret);
    const full: Message = { ...msg, grant: grant(msg.user) };
    db.prepare("INSERT OR IGNORE INTO team_events(tenant,receipt,payload) VALUES(?,?,?)").run(
      tenant,
      receipt,
      JSON.stringify(full),
    );
    return true;
  }

  function receive(raw: string, headers: IncomingHttpHeaders) {
    ok(Buffer.byteLength(raw) <= limit);
    let user: string,
      channel: string,
      post: string,
      root: string,
      receipt: string,
      text: string,
      mentioned = false,
      rootResolved = true;
    const attachments: { id: string; name: string; mimetype?: string; url?: string }[] = [];

    if (c.provider === "slack") {
      const stamp = string(headers["x-slack-request-timestamp"]);
      ok(/^\d{10}$/.test(stamp) && Math.abs(now() / 1000 - Number(stamp)) <= 300);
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
      if (e.type === "app_home_opened") {
        const tab = typeof e.tab === "string" ? e.tab : "home";
        if (tab !== "home") return {};
        const homeUser = id(e.user);
        if (!isMember(homeUser)) return {};
        const evtId = id(
          String(body.event_id ?? `${homeUser}_${now()}`).replace(/[^a-zA-Z0-9_-]/g, "_"),
        );
        enqueue(
          {
            user: homeUser,
            channel: c.channel,
            root: `home_${homeUser}`,
            post: `home_${homeUser}`,
            command: "__home__",
            source: "home",
            rootResolved: true,
          },
          `home:${evtId}`,
        );
        return {};
      }
      channel = id(e.channel);
      if (!channels.has(channel)) return {};
      const subtype = typeof e.subtype === "string" ? e.subtype : undefined;
      if (
        e.bot_id ||
        (subtype && subtype !== "file_share" && subtype !== "thread_broadcast") ||
        e.user === c.bot ||
        !["message", "app_mention"].includes(String(e.type))
      )
        return {};
      user = id(e.user);
      if (!isMember(user)) return {};
      post = timestamp(e.ts);
      root = timestamp(e.thread_ts ?? post);
      receipt = post;
      text = typeof e.text === "string" ? e.text : "";
      if (Array.isArray(e.files)) {
        for (const f of e.files.slice(0, 5)) {
          if (!f || typeof f !== "object" || Array.isArray(f)) continue;
          const fileObj = f as Record<string, unknown>;
          if (typeof fileObj.id === "string" && typeof fileObj.name === "string") {
            let safeUrl: string | undefined;
            if (typeof fileObj.permalink === "string") {
              try {
                const parsed = https(fileObj.permalink);
                if (parsed.hostname === "slack.com" || parsed.hostname.endsWith(".slack.com")) {
                  safeUrl = parsed.href;
                }
              } catch {
                // Ignore non-HTTPS or malformed attachment URLs.
              }
            }
            attachments.push({
              id: fileObj.id.slice(0, 64),
              name: fileObj.name.slice(0, 120),
              mimetype:
                typeof fileObj.mimetype === "string" ? fileObj.mimetype.slice(0, 64) : undefined,
              url: safeUrl,
            });
          }
        }
      }
      const parsed = parseSlackTrigger(text, c.bot);
      if (!parsed) {
        // In an already-tracked thread with AI naturalLanguage enabled, accept follow-up replies.
        if (c.ai?.enabled && c.ai.naturalLanguage && text.trim() && read(root)) {
          enqueue(
            {
              user,
              channel,
              root,
              post,
              command: text.trim(),
              natural: true,
              source: "webhook",
              rootResolved: true,
              ...(attachments.length ? { attachments } : {}),
            },
            receipt,
          );
        }
        return {};
      }
      text = parsed.text;
      mentioned = parsed.mentioned;
    } else {
      const body = record(
        raw.trimStart().startsWith("{")
          ? JSON.parse(raw)
          : Object.fromEntries(new URLSearchParams(raw)),
      );
      same(string(body.token), signing);
      ok(body.team_id === c.workspace);
      channel = id(body.channel_id);
      if (!channels.has(channel)) return {};
      if (body.user_id === c.bot) return {};
      user = id(body.user_id);
      if (!isMember(user)) return {};
      post = id(body.post_id);
      receipt = post;
      root = post;
      rootResolved = false;
      const parsed = parseMattermostTrigger(string(body.text), c.botUsername);
      if (!parsed) return {};
      text = parsed.text;
      mentioned = parsed.mentioned;
    }

    if (!text) return {};
    const firstWord = /^([a-zA-Z0-9-]+)/.exec(text)?.[1]?.toLowerCase() ?? "";
    const natural = !knownVerbs.has(firstWord) && (mentioned || Boolean(c.ai?.enabled));
    if (!natural && !knownVerbs.has(firstWord)) {
      // Unknown command verb without AI enabled: still enqueue so user receives helpful guidance.
    }
    ok(text.length <= 1200 && !hasUnsafeControl(text));
    enqueue(
      {
        user,
        channel,
        root,
        post,
        command: text,
        ...(natural ? { natural: true } : {}),
        source: "webhook",
        rootResolved,
        ...(attachments.length ? { attachments } : {}),
      },
      receipt,
    );
    return {};
  }

  function receiveAction(raw: string, headers: IncomingHttpHeaders) {
    let action: ActionCommand | undefined;
    if (c.provider === "slack") {
      action = parseSlackInteraction(raw, headers, signing, { workspace: c.workspace, app: c.app });
    } else {
      action = parseMattermostAction(raw, headers, signing, { workspace: c.workspace });
    }
    if (!action) return {};
    if (!channels.has(action.channel) || !isMember(action.user)) return {};
    enqueue(
      {
        user: action.user,
        channel: action.channel,
        root: action.root,
        post: action.post,
        command: action.command,
        source: "action",
        rootResolved: true,
      },
      action.receipt,
    );
    return { ok: true };
  }

  function receiveSlashCommand(raw: string, headers: IncomingHttpHeaders) {
    ok(c.provider === "slack");
    const cmd = parseSlackSlashCommand(raw, headers, signing, {
      workspace: c.workspace,
      app: c.app,
    });
    if (!channels.has(cmd.channel) || !isMember(cmd.user)) {
      return { response_type: "ephemeral", text: "Unavailable for this channel or user." };
    }
    const okEnqueued = enqueue(
      {
        user: cmd.user,
        channel: cmd.channel,
        root: cmd.root,
        post: cmd.post,
        command: cmd.command,
        source: "slash",
        rootResolved: true,
      },
      cmd.receipt,
    );
    return {
      response_type: "ephemeral",
      text: okEnqueued ? "Queued command. Reply will post in channel." : "Command rejected.",
    };
  }

  function receiveWebSocketPost(event: MattermostPostedEvent) {
    ok(c.provider === "mattermost");
    const isDm = event.channelType === "D" || event.channelType === "G";
    if (!isDm) {
      if (event.teamId && event.teamId !== c.workspace) return false;
      if (!channels.has(event.channelId)) return false;
    } else if (!c.allowDirectMessages) {
      return false;
    }
    if (!isMember(event.userId)) return false;
    const inActiveThread = event.rootId !== event.postId && Boolean(read(event.rootId));
    const parsed = parseMattermostTrigger(event.message, c.botUsername, inActiveThread);
    if (!parsed || !parsed.text) return false;
    const firstWord = /^([a-zA-Z0-9-]+)/.exec(parsed.text)?.[1]?.toLowerCase() ?? "";
    const natural =
      !knownVerbs.has(firstWord) && (parsed.mentioned || inActiveThread || Boolean(c.ai?.enabled));
    const attachments = event.fileIds.slice(0, 5).map((fid) => ({
      id: fid,
      name: `file-${fid}`,
    }));
    return enqueue(
      {
        user: event.userId,
        channel: event.channelId,
        root: event.rootId,
        post: event.postId,
        command: parsed.text,
        ...(natural ? { natural: true } : {}),
        source: "ws",
        rootResolved: true,
        ...(attachments.length ? { attachments } : {}),
      },
      event.postId,
    );
  }

  async function api(path: string, body?: object, method?: "GET" | "POST" | "PUT" | "DELETE") {
    const httpMethod = method ?? (body ? "POST" : "GET");
    return record(
      await json(
        await send(request, origin + path, {
          method: httpMethod,
          headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
          body: body ? JSON.stringify(body) : undefined,
        }),
      ),
    );
  }

  async function react(channelId: string, postId: string, emoji: string, remove = false) {
    if (!c.reactions || postId.startsWith("slash_") || postId.startsWith("home_")) return;
    try {
      if (c.provider === "slack") {
        await api(remove ? "/api/reactions.remove" : "/api/reactions.add", {
          channel: channelId,
          timestamp: postId,
          name: emoji,
        });
      } else if (remove) {
        await api(`/api/v4/users/${c.bot}/posts/${postId}/reactions/${emoji}`, undefined, "DELETE");
      } else {
        await api("/api/v4/reactions", {
          user_id: c.bot,
          post_id: postId,
          emoji_name: emoji,
        });
      }
    } catch {
      // Reactions are best-effort; never fail command delivery if reaction scopes are absent.
    }
  }

  async function reply(
    root: string,
    message: string,
    route?: Role,
    channelId = c.channel,
    card?: { discussion: Discussion; updateExisting?: boolean },
  ) {
    checkPublication(message, signing, token, trackerSecret);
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

    const useCard = Boolean(c.editableCard && card);
    const statusCard = useCard && card ? buildStatusCard(card.discussion, restricted) : undefined;

    if (c.provider === "slack") {
      if (useCard && card?.updateExisting && card.discussion.cardPostId && !route) {
        const updated = await api("/api/chat.update", {
          channel: channelId,
          ts: card.discussion.cardPostId,
          text: message,
          blocks: renderSlackBlocks(statusCard!, root),
        });
        ok(updated.ok === true);
        return String(updated.ts ?? card.discussion.cardPostId);
      }
      const payload: Record<string, unknown> = {
        channel: channelId,
        text: message,
        mrkdwn: !!mention || useCard,
        unfurl_links: false,
        unfurl_media: false,
      };
      if (!root.startsWith("slash_")) payload.thread_ts = root;
      if (statusCard) payload.blocks = renderSlackBlocks(statusCard, root);
      const result = await api("/api/chat.postMessage", payload);
      ok(result.ok === true && result.channel === channelId && timestamp(result.ts));
      return String(result.ts);
    } else {
      if (useCard && card?.updateExisting && card.discussion.cardPostId && !route) {
        const updated = await api(
          `/api/v4/posts/${card.discussion.cardPostId}`,
          {
            id: card.discussion.cardPostId,
            message,
            props: {
              attachments: renderMattermostAttachments(statusCard!, root, c.actionUrl),
            },
          },
          "PUT",
        );
        ok(id(updated.id));
        return String(updated.id);
      }
      const payload: Record<string, unknown> = {
        channel_id: channelId,
        root_id: root,
        message,
      };
      if (statusCard) {
        payload.props = {
          attachments: renderMattermostAttachments(statusCard, root, c.actionUrl),
        };
      }
      const result = await api("/api/v4/posts", payload);
      ok(result.channel_id === channelId && id(result.id));
      return String(result.id);
    }
  }

  function read(root: string): Discussion | undefined {
    const row = db
      .prepare("SELECT data FROM team_threads WHERE tenant=? AND root=?")
      .get(tenant, root);
    return row ? JSON.parse(String(row.data)) : undefined;
  }

  function save(root: string, d: Discussion) {
    d.trackerKey = trackerKey;
    d.updatedAt = now();
    db.prepare(
      "INSERT INTO team_threads(tenant,root,data) VALUES(?,?,?) ON CONFLICT(tenant,root) DO UPDATE SET data=excluded.data",
    ).run(tenant, root, JSON.stringify(d));
  }

  function listThreads(): { root: string; d: Discussion }[] {
    return db
      .prepare("SELECT root, data FROM team_threads WHERE tenant=? ORDER BY rowid DESC LIMIT 200")
      .all(tenant)
      .map((row) => ({
        root: String(row.root),
        d: JSON.parse(String(row.data)) as Discussion,
      }));
  }

  function digestReport(filterRole?: Role): string {
    const all = listThreads();
    const active = all.filter(({ d }) => d.state !== "completed" && d.state !== "canceled");
    if (!active.length) return "No active threads in this channel.";
    const filtered = filterRole
      ? active.filter(
          ({ d }) =>
            d.assigned === filterRole ||
            (filterRole === "qa" &&
              Boolean(d.build) &&
              !d.failed &&
              (d.passed?.length ?? 0) < d.criteria.length) ||
            (filterRole === "developer" && d.failed) ||
            ((filterRole === "owner" || filterRole === "manager") &&
              (!d.issue || d.paused || d.failed)),
        )
      : active;
    if (!filtered.length) return `Nothing currently waiting on ${filterRole}.`;
    const lines = filtered.slice(0, 15).map(({ d }) => `- ${d.title}: ${formatSummary(d)}`);
    return `${filterRole ? `Items needing ${filterRole}` : "Active channel digest"} (${filtered.length}):\n${lines.join("\n")}`;
  }

  function blockedReport(): string {
    const blocked = listThreads().filter(
      ({ d: item }) =>
        item.state !== "completed" &&
        item.state !== "canceled" &&
        (item.paused ||
          item.failed ||
          !item.criteria.length ||
          item.assets?.some((a) => a.status === "requested")),
    );
    if (!blocked.length) return "No blocked threads in this channel.";
    return `Blocked items (${blocked.length}):\n${blocked
      .slice(0, 15)
      .map(({ d: item }) => `- ${item.title}: ${formatSummary(item)}`)
      .join("\n")}`;
  }

  async function syncLinearDescription(d: Discussion) {
    if (!d.issue || !trackerCfg.create) return;
    const updated = await desk.update(d.issue, { title: d.title, description: description(d) });
    applyLinearInfo(d, updated);
    d.scopeVersion = (d.scopeVersion ?? 1) + 1;
  }

  function applyLinearInfo(d: Discussion, info: LinearIssueInfo) {
    d.issue = info.id;
    d.identifier = info.identifier;
    d.state = info.state;
    if (info.stateName) d.stateName = info.stateName;
    if (info.url) d.url = info.url;
    if (info.assignee) d.assignee = info.assignee;
    if (info.labels) d.labels = info.labels;
    if (info.parent) d.parent = info.parent;
  }

  async function handleNaturalConversation(m: Message, d: Discussion | undefined, who: Role) {
    const queryText = d ? `${d.title} ${m.command}` : m.command;
    let relatedIssues: LinearIssueInfo[] = [];
    if (!restricted) {
      try {
        const searchTerm = queryText
          .split(/\s+/)
          .filter((w) => w.length >= 4)
          .slice(0, 3)
          .join(" ");
        if (searchTerm) relatedIssues = await desk.search(searchTerm, 5);
      } catch {
        // Search is advisory; proceed without blocking conversation.
      }
    }
    const repoPlans = [];
    if (!restricted) {
      for (const repo of hooks?.repos ?? []) {
        try {
          repoPlans.push(discoverRepoScope(queryText, repo));
        } catch {
          // Skip unavailable repo snapshots.
        }
      }
    }
    const proposal = await scopeConversation({
      message: m.command,
      senderRole: who,
      threadTitle: d?.title,
      criteria: d?.criteria ?? [],
      notes: d?.notes ?? [],
      relatedIssues,
      repoPlans,
      style: c.ai?.personality as Personality | undefined,
      engine: hooks?.engine,
      secrets: [signing, token, trackerSecret],
    });
    const draft: Discussion = d ?? {
      title: proposal.proposedTitle ?? m.command.slice(0, 120),
      criteria: [],
      notes: [],
      channelId: m.channel,
    };
    draft.proposal = proposal;
    if (m.attachments?.length) {
      draft.attachments = [
        ...(draft.attachments ?? []),
        ...m.attachments.map((a) => ({ ...a, by: m.user, at: now() })),
      ].slice(-20);
    }
    save(m.root, draft);
    return formatProposalReply(proposal, repoPlans, restricted);
  }

  async function act(m: Message, d: Discussion | undefined) {
    const who = member(m.user);
    const admin = who === "owner" || who === "manager";

    // Merge incoming attachments onto existing thread if present.
    if (d && m.attachments?.length) {
      d.attachments = [
        ...(d.attachments ?? []),
        ...m.attachments.map((a) => ({ ...a, by: m.user, at: now() })),
      ].slice(-20);
    }

    const match = /^([a-zA-Z0-9-]+)(?:\s+([\s\S]+))?$/.exec(m.command);
    const verb = match?.[1]?.toLowerCase() ?? "";
    const arg = match?.[2]?.trim() ?? "";

    // Channel-wide queries work even outside an existing thread.
    if (verb === "blocked" && !arg) return blockedReport();
    if (verb === "needs-me" && !arg) return digestReport(who);
    if (verb === "digest") {
      const targetRole = arg && role.safeParse(arg).success ? role.parse(arg) : undefined;
      return digestReport(targetRole);
    }
    if (verb === "help" && !arg) return help;

    if (m.natural || (c.ai?.enabled && !knownVerbs.has(verb))) {
      return handleNaturalConversation(m, d, who);
    }
    if (!match) return help;

    if (verb === "scope" && !d && arg && arg.length <= 180) {
      const titleLine = arg.replace(/\s+/g, " ").trim();
      d = {
        title: titleLine,
        criteria: [],
        notes: [],
        channelId: m.channel,
        ...(m.attachments?.length
          ? { attachments: m.attachments.map((a) => ({ ...a, by: m.user, at: now() })) }
          : {}),
      };
      save(m.root, d);
      return "Draft started. What should users see? Add one hexy criterion per expected result, then ask the owner or manager to create the issue.";
    }

    if (verb === "attach" && !d && admin && arg) {
      const parsedRef = c.plan ? parsePlanRef(arg, planOrigin) : parseLinearRef(arg);
      if (!parsedRef)
        return c.plan
          ? "Provide an It's a Plan issue number, slug (e.g. TEAM-42), or issue URL."
          : "Provide a Linear identifier (e.g. DEV-42), Linear URL, or issue UUID.";
      const issue = await desk.lookup(arg);
      if (!issue) return "No matching issue in this project.";
      const importedCriteria = extractNumberedCriteria(issue.description);
      d = {
        title: issue.title ?? "Attached issue",
        criteria: importedCriteria,
        notes: [],
        channelId: m.channel,
        issue: issue.id,
      };
      applyLinearInfo(d, issue);
      save(m.root, d);
      return `${formatSummary(d)}${d.url ? `\n${d.url}` : ""}`;
    }

    if (!d) return help;
    d.channelId = d.channelId ?? m.channel;

    if (verb === "apply-proposal" && !arg && d.proposal) {
      if (d.proposal.proposedTitle && !d.issue) d.title = d.proposal.proposedTitle.slice(0, 180);
      for (const crit of d.proposal.proposedCriteria ?? []) {
        if (d.criteria.length < 20 && !d.criteria.includes(crit)) d.criteria.push(crit);
      }
      if (d.proposal.nextRole && admin) d.assigned = d.proposal.nextRole;
      d.proposal = undefined;
      if (d.issue && admin && trackerCfg.create) await syncLinearDescription(d);
      save(m.root, d);
      return `Adopted proposal.\n${formatSummary(d)}`;
    }

    if (verb === "plan" && !arg) {
      // Never echo live mentions, markup or links from the original thread.
      const parts = [
        d.title,
        ...d.criteria.map((v, i) => `${i + 1}. ${v}`),
        ...d.notes.map((n) => `${n.role} — ${n.text}`),
      ];
      if (d.design) {
        parts.push(`design — ${d.design.decision}${d.design.approved ? " (approved)" : ""}`);
      }
      if (d.assets?.length) {
        parts.push(...d.assets.map((a) => `asset #${a.id} [${a.status}] — ${a.spec}`));
      }
      if (d.claims?.length) {
        parts.push(`claims — ${d.claims.map((cl) => cl.scope).join(", ")}`);
      }
      const preview = parts
        .join("\n")
        .replace(/https?:\/\/\S+/gi, "[link]")
        .replace(/[^\p{L}\p{N} ,.!?\n—#[\]-]/gu, " ");
      return `${formatSummary(d)}\n${Array.from(preview).slice(0, 3000).join("")}`;
    }

    if (verb === "status" && !arg) {
      if (d.issue) {
        const found = await desk.lookup(d.issue);
        if (!found) return "Issue unavailable in this project.";
        applyLinearInfo(d, found);
      }
      if (d.pr && hooks?.inspectPR) {
        const prState = await hooks.inspectPR(d.pr.url).catch(() => undefined);
        if (prState) Object.assign(d.pr, prState);
      }
    } else if (verb === "resync" && !arg && admin && d.issue) {
      const found = await desk.lookup(d.issue);
      if (!found) return "Issue unavailable in this project.";
      applyLinearInfo(d, found);
      if (trackerCfg.create && d.criteria.length) {
        await syncLinearDescription(d);
      } else if (found.title) {
        d.title = found.title;
        const imported = extractNumberedCriteria(found.description);
        if (imported.length) d.criteria = imported;
      }
      d.passed = [];
      d.reviewers = {};
      save(m.root, d);
      return `Scope resynced with ${trackerName}.\n${formatSummary(d)}`;
    } else if (verb === "criterion" && arg && d.criteria.length < 20 && (!d.issue || admin)) {
      if (
        d.criteria.join("").length + d.notes.map((n) => n.text).join("").length + arg.length >
        10000
      )
        return "Draft full. Split this work into a new thread.";
      const cleaned = arg.replace(/\s+/g, " ").trim();
      if (!d.criteria.includes(cleaned)) d.criteria.push(cleaned);
      d.build = undefined;
      d.buildLabel = undefined;
      d.passed = [];
      d.reviewers = {};
      if (d.issue && admin && trackerCfg.create) await syncLinearDescription(d);
    } else if (verb === "edit" && admin) {
      const em = /^criterion\s+(\d+)\s+([\s\S]+)$/i.exec(arg);
      if (!em) return "Use hexy edit criterion <number> <new text>.";
      const idx = Number(em[1]) - 1;
      const nextText = em[2]!.replace(/\s+/g, " ").trim();
      if (!Number.isInteger(idx) || idx < 0 || idx >= d.criteria.length || !nextText) {
        return "Check the criterion number and updated text.";
      }
      d.criteria[idx] = nextText;
      d.passed = [];
      d.reviewers = {};
      if (d.issue && trackerCfg.create) await syncLinearDescription(d);
    } else if (verb === "remove" && admin) {
      const rm = /^criterion\s+(\d+)$/i.exec(arg);
      if (!rm) return "Use hexy remove criterion <number>.";
      const idx = Number(rm[1]) - 1;
      if (!Number.isInteger(idx) || idx < 0 || idx >= d.criteria.length) {
        return "Check the criterion number.";
      }
      d.criteria.splice(idx, 1);
      d.passed = [];
      d.reviewers = {};
      if (d.issue && trackerCfg.create) await syncLinearDescription(d);
    } else if (
      verb === "note" &&
      arg &&
      d.notes.length < 20 &&
      (!d.issue ||
        admin ||
        who === "qa" ||
        who === "designer" ||
        who === "graphics" ||
        who === "developer")
    ) {
      if (
        d.criteria.join("").length + d.notes.map((n) => n.text).join("").length + arg.length >
        10000
      )
        return "Draft full. Split this work into a new thread.";
      const cleaned = arg.replace(/\s+/g, " ").trim();
      if (!d.notes.some((n) => n.role === who && n.text === cleaned)) {
        d.notes.push({ role: who, text: cleaned });
        if (d.issue && trackerCfg.create) await syncLinearDescription(d);
      }
    } else if (verb === "assign" && admin && role.safeParse(arg).success) {
      d.assigned = role.parse(arg);
      d.lastNudgeAt = undefined;
      d.nudgeCount = 0;
    } else if ((verb === "pause" || verb === "resume") && admin && !arg) {
      d.paused = verb === "pause";
    } else if (
      verb === "create" &&
      !arg &&
      admin &&
      trackerCfg.create &&
      !d.paused &&
      d.criteria.length
    ) {
      if (!d.issue) {
        d.issue = randomUUID();
        save(m.root, d);
      }
      const desc = description(d);
      let issue = await desk.lookup(d.issue);
      if (!issue && c.plan) {
        const candidates = await desk.search(d.title, 5);
        issue = candidates.find((cand) => cand.title === d.title && cand.description === desc);
      }
      if (!issue) issue = await desk.create(d.issue, d.title, desc);
      applyLinearInfo(d, issue);
      d.scopeVersion = 1;
    } else if (
      verb === "authorize" &&
      !arg &&
      admin &&
      trackerCfg.authorize &&
      trackerCfg.executeLabel &&
      d.issue &&
      d.identifier &&
      d.criteria.length &&
      !d.paused
    ) {
      const updated = await desk.addLabel(d.issue, trackerCfg.executeLabel);
      applyLinearInfo(d, updated);
      d.authorized = true;
      save(m.root, d);
      return `HexyBot execution authorized on ${d.identifier}.\n${formatSummary(d)}`;
    } else if (
      verb === "split" &&
      arg &&
      arg.length <= 180 &&
      admin &&
      trackerCfg.create &&
      d.issue &&
      !d.paused
    ) {
      const childId = randomUUID();
      const child = await desk.create(
        childId,
        arg.replace(/\s+/g, " ").trim(),
        `Split from ${d.identifier ?? d.title}`,
        {
          parentId: d.issue,
        },
      );
      d.children = [...new Set([...(d.children ?? []), child.identifier])];
      save(m.root, d);
      return `Created child issue ${child.identifier}${child.url ? ` (${child.url})` : ""} under ${d.identifier}.\n${formatSummary(d)}`;
    } else if (verb === "design" && arg && (who === "designer" || admin)) {
      const urlMatch = /(https:\/\/\S+)/.exec(arg);
      let safeRef: string | undefined;
      if (urlMatch) {
        try {
          safeRef = https(urlMatch[1]!).href;
        } catch {
          return "Design reference must be a valid HTTPS URL.";
        }
      }
      const textOnly = arg.replace(/https:\/\/\S+/g, "").trim() || "Design reference updated";
      d.design = { decision: textOnly.slice(0, 400), ref: safeRef, by: m.user, at: now() };
      if (d.issue && trackerCfg.create) await syncLinearDescription(d);
      save(m.root, d);
      return `Design decision recorded.\n${formatSummary(d)}`;
    } else if (
      (verb === "design-pass" || verb === "design-fail") &&
      (who === "designer" || admin)
    ) {
      if (!d.design) {
        d.design = { decision: "Visual review", by: m.user, at: now() };
      }
      d.design.approved = verb === "design-pass";
      d.design.approvedBy = m.user;
      if (verb === "design-fail") {
        d.assigned = "developer";
        if (arg) d.notes.push({ role: who, text: `Design rejected: ${arg.slice(0, 400)}` });
      }
      if (d.issue && trackerCfg.create) await syncLinearDescription(d);
      save(m.root, d);
      return verb === "design-fail"
        ? `Handoff to developer. Design review requested changes${arg ? `: ${arg}` : ""}.\n${formatSummary(d)}`
        : `Design sign-off recorded.\n${formatSummary(d)}`;
    } else if (verb === "asset" && arg) {
      const am = /^(request|deliver)\s+([\s\S]+)$/i.exec(arg);
      if (!am) return "Use hexy asset request <spec> or hexy asset deliver <ref>.";
      const sub = am[1]!.toLowerCase();
      const detail = am[2]!.replace(/\s+/g, " ").trim().slice(0, 400);
      d.assets = d.assets ?? [];
      if (
        sub === "request" &&
        (admin || who === "designer" || who === "graphics" || who === "developer")
      ) {
        const nextId = d.assets.length + 1;
        d.assets.push({ id: nextId, spec: detail, status: "requested", by: m.user });
        d.assigned = "graphics";
        if (d.issue && trackerCfg.create) await syncLinearDescription(d);
        save(m.root, d);
        return `Handoff to graphics. Asset #${nextId} requested: ${detail}\n${formatSummary(d)}`;
      }
      if (sub === "deliver" && (who === "graphics" || admin)) {
        const pending = d.assets.find((a) => a.status === "requested");
        if (pending) {
          pending.status = "delivered";
          pending.ref = detail;
          pending.deliveredBy = m.user;
        } else {
          d.assets.push({
            id: d.assets.length + 1,
            spec: "Delivered asset",
            status: "delivered",
            ref: detail,
            by: m.user,
            deliveredBy: m.user,
          });
        }
        d.assigned = "developer";
        if (d.issue && trackerCfg.create) await syncLinearDescription(d);
        save(m.root, d);
        return `Handoff to developer. Graphics asset delivered (${detail}).\n${formatSummary(d)}`;
      }
      return `Unavailable for this role or stage. ${help}`;
    } else if (verb === "claim" && (who === "developer" || admin)) {
      const scope = (arg || "full issue").slice(0, 120);
      d.claims = (d.claims ?? []).filter((cl) => cl.user !== m.user);
      d.claims.push({ user: m.user, scope, at: now() });
      save(m.root, d);
      return `Claim recorded (${scope}). HexyBot will leave this claimed scope alone.\n${summary(d, restricted)}`;
    } else if (verb === "release" && !arg && (who === "developer" || admin)) {
      d.claims = (d.claims ?? []).filter((cl) => cl.user !== m.user);
      save(m.root, d);
      return `Claim released.\n${summary(d, restricted)}`;
    } else if (verb === "pr" && arg && (who === "developer" || admin)) {
      const pm = ghPullPattern.exec(arg.trim());
      if (!pm) return "Provide a full GitHub PR URL (https://github.com/owner/repo/pull/123).";
      d.pr = { url: pm[0], number: Number(pm[1]) };
      if (hooks?.inspectPR) {
        const prState = await hooks.inspectPR(d.pr.url).catch(() => undefined);
        if (prState) Object.assign(d.pr, prState);
      }
      save(m.root, d);
      return `Linked PR #${d.pr.number}.\n${summary(d, restricted)}`;
    } else if (
      verb === "build" &&
      (who === "developer" || admin) &&
      d.identifier &&
      !d.paused &&
      d.criteria.length
    ) {
      const parts = arg.split(/\s+/).filter(Boolean);
      let resolvedSha: string | undefined;
      let resolvedLabel: string | undefined;
      if (parts.length === 1) {
        const found = resolveBuildSha(parts[0]!);
        resolvedSha = found?.sha;
        resolvedLabel = found?.label;
      } else if (parts.length === 2 && buildLabelPattern.test(parts[0]!) && sha40.test(parts[1]!)) {
        resolvedLabel = parts[0]!;
        resolvedSha = parts[1]!;
        registerBuild(resolvedLabel, resolvedSha);
      }
      if (!resolvedSha)
        return "Provide a 40-character SHA, a registered build label, or <label> <40-char SHA>.";
      if (d.rejected?.includes(resolvedSha)) return "A failed retest needs a new build.";
      if (d.build !== resolvedSha || d.buildLabel !== resolvedLabel) {
        d.build = resolvedSha;
        d.buildLabel = resolvedLabel;
        d.passed = [];
        d.reviewers = {};
        d.failed = false;
        d.failReason = undefined;
        d.requestedPendingBuild = undefined;
      }
    } else if ((verb === "pass" || verb === "fail") && who === "qa" && d.build && !d.paused) {
      const parts = arg.split(/\s+/).filter(Boolean);
      const i = Number(parts[0]);
      if (!Number.isInteger(i) || i < 1 || i > d.criteria.length) {
        return "Check the criterion number and current build.";
      }
      const refToken = parts[1];
      let targetSha = d.build;
      let reason = "";
      if (refToken) {
        if (refToken === d.build || (d.buildLabel && refToken === d.buildLabel)) {
          targetSha = d.build;
          reason = parts.slice(2).join(" ").trim();
        } else {
          const resolved = resolveBuildSha(refToken);
          if (resolved?.sha === d.build) {
            targetSha = resolved.sha;
            reason = parts.slice(2).join(" ").trim();
          } else {
            return "Check the criterion number and current build.";
          }
        }
      }
      if (targetSha !== d.build || (verb === "pass" && reason)) {
        return "Check the criterion number and current build.";
      }
      if (verb === "fail") {
        d.failed = true;
        d.failReason = reason || undefined;
        d.rejected = [...new Set([...(d.rejected ?? []), d.build])];
        d.passed = [];
        d.reviewers = {};
        d.assigned = "developer";
        if (d.issue && trackerCfg.commentSync && trackerCfg.create) {
          await desk
            .comment(
              d.issue,
              `QA failed criterion ${i} on build ${d.buildLabel ?? d.build}${reason ? `: ${reason}` : ""}.`,
            )
            .catch(() => {});
        }
      } else if (!d.failed) {
        d.passed = [...new Set([...(d.passed ?? []), i])];
        d.reviewers = { ...d.reviewers, [i]: m.user };
        if (
          d.passed.length === d.criteria.length &&
          d.issue &&
          trackerCfg.commentSync &&
          trackerCfg.create
        ) {
          await desk
            .comment(
              d.issue,
              `QA accepted all ${d.criteria.length} criteria on build ${d.buildLabel ?? d.build}.`,
            )
            .catch(() => {});
        }
      } else return "A failed retest needs a new build.";
    } else return `Unavailable for this role or stage. ${help}`;

    save(m.root, d);
    if (verb === "fail") {
      const failNum = Number(arg.split(/\s+/)[0]);
      return `Handoff to developer. Criterion ${failNum} failed${d.failReason ? ` (${d.failReason})` : ""}. Investigate before submitting a new build.\n${formatSummary(d)}`;
    }
    return verb === "assign"
      ? `Handoff to ${d.assigned}. Review hexy plan in this thread.\n${formatSummary(d)}`
      : formatSummary(d);
  }

  let busy = false;
  let lastPollAt = 0;

  async function drain() {
    if (busy) return;
    busy = true;
    try {
      const rows = db
        .prepare(
          "SELECT seq,payload,response,retries FROM team_events WHERE tenant=? AND payload IS NOT NULL AND retries>=0 AND retries<5 ORDER BY seq LIMIT 50",
        )
        .all(tenant);
      const blockedRoots = new Set<string>();
      for (const row of rows) {
        const m: Message = JSON.parse(String(row.payload));
        if (blockedRoots.has(m.root)) continue;
        try {
          if (!isMember(m.user) || grant(m.user) !== m.grant) {
            db.prepare(
              "UPDATE team_events SET payload=NULL,response=NULL,retries=-1 WHERE seq=?",
            ).run(Number(row.seq));
            console.warn("Team chat grant changed. Request cancelled.", Number(row.seq));
            continue;
          }
          if (m.source === "home" && c.provider === "slack") {
            const who = member(m.user);
            const sections = hooks?.homeSections
              ? hooks.homeSections(m.user)
              : {
                  role: who,
                  needsMe: digestReport(who),
                  blocked: blockedReport(),
                  active: digestReport(),
                };
            const view = renderSlackHomeView(sections);
            checkPublication(JSON.stringify(view), signing, token, trackerSecret);
            const published = await api("/api/views.publish", { user_id: m.user, view });
            ok(published.ok === true);
            db.prepare("UPDATE team_events SET payload=NULL,response=NULL WHERE seq=?").run(
              Number(row.seq),
            );
            continue;
          }
          if (c.provider === "mattermost" && m.source !== "ws" && m.source !== "action") {
            const p = await api(`/api/v4/posts/${m.post}`);
            const validPost =
              p.id === m.post &&
              p.user_id === m.user &&
              p.channel_id === m.channel &&
              p.delete_at === 0 &&
              typeof p.message === "string" &&
              parseMattermostTrigger(p.message, c.botUsername)?.text === m.command;
            if (!validPost) {
              // Deleted, edited, or mismatched Mattermost post is a permanent mismatch: cancel cleanly
              // instead of leaving payload IS NOT NULL and deadlocking chatAccepted().
              db.prepare(
                "UPDATE team_events SET payload=NULL,response=NULL,retries=-2 WHERE seq=?",
              ).run(Number(row.seq));
              console.warn(
                "Mattermost source post deleted or modified. Request cancelled.",
                Number(row.seq),
              );
              continue;
            }
            m.root = p.root_id ? id(p.root_id) : m.post;
            m.rootResolved = true;
          }
          await react(m.channel, m.post, "eyes");
          const existing = read(m.root);
          const response = row.response === null ? await act(m, existing) : string(row.response);
          db.prepare("UPDATE team_events SET response=? WHERE seq=?").run(
            response,
            Number(row.seq),
          );
          const updatedDiscussion = read(m.root);
          const handoff = role.safeParse(/^Handoff to (\w+)\./.exec(response)?.[1]);
          const postedId = await reply(
            m.root,
            response,
            handoff.success ? handoff.data : undefined,
            m.channel,
            updatedDiscussion
              ? {
                  discussion: updatedDiscussion,
                  updateExisting: Boolean(updatedDiscussion.cardPostId && !handoff.success),
                }
              : undefined,
          );
          if (
            c.editableCard &&
            updatedDiscussion &&
            !updatedDiscussion.cardPostId &&
            !handoff.success
          ) {
            updatedDiscussion.cardPostId = postedId;
            save(m.root, updatedDiscussion);
          }
          await react(m.channel, m.post, "eyes", true);
          await react(m.channel, m.post, "white_check_mark");
          db.prepare("UPDATE team_events SET payload=NULL,response=NULL WHERE seq=?").run(
            Number(row.seq),
          );
        } catch {
          await react(m.channel, m.post, "eyes", true);
          db.prepare("UPDATE team_events SET retries=retries+1 WHERE seq=?").run(Number(row.seq));
          blockedRoots.add(m.root);
          if (Number(row.retries) >= 4) {
            console.error(
              "Team chat request held after five attempts. Check delivery before retrying.",
              Number(row.seq),
            );
          }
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
      lastPollAt = now();
      for (const row of db
        .prepare(
          "SELECT root FROM team_threads WHERE tenant=? AND json_extract(data,'$.identifier') IS NOT NULL ORDER BY checked,rowid LIMIT 20",
        )
        .all(tenant)) {
        const root = String(row.root),
          d = read(root);
        db.prepare("UPDATE team_threads SET checked=? WHERE tenant=? AND root=?").run(
          lastPollAt,
          tenant,
          root,
        );
        if (!d?.issue || d.paused) continue;
        const threadChannel = d.channelId ?? c.channel;
        try {
          const found = await desk.lookup(d.issue);
          if (
            found &&
            (found.state !== d.state || (found.stateName && found.stateName !== d.stateName))
          ) {
            applyLinearInfo(d, found);
            await reply(root, formatSummary(d), undefined, threadChannel, {
              discussion: d,
              updateExisting: true,
            });
            save(root, d);
          }
          if (d.pr && hooks?.inspectPR) {
            const prState = await hooks.inspectPR(d.pr.url).catch(() => undefined);
            if (prState && (prState.checks !== d.pr.checks || prState.state !== d.pr.state)) {
              Object.assign(d.pr, prState);
              const alertRole = prState.checks === "failed" ? "developer" : undefined;
              await reply(
                root,
                `PR #${d.pr.number} update: ${prState.state ?? "open"}${prState.checks ? ` · CI ${prState.checks}` : ""}${prState.reviewFindings ? ` · ${prState.reviewFindings} review findings` : ""}.\n${formatSummary(d)}`,
                alertRole,
                threadChannel,
              );
              save(root, d);
            }
          }
          if (
            found &&
            requestQA &&
            d.criteria.length &&
            found.state !== "completed" &&
            found.state !== "canceled"
          ) {
            const qaResult = requestQA({
              organization: scope.organization,
              team: scope.team,
              project: scope.project,
              issue: d.issue,
              scopeHash: digest([d.title, description(d)]),
            });
            const normalized =
              typeof qaResult === "string"
                ? { sha: qaResult, ready: true, buildLabel: undefined }
                : qaResult;
            if (normalized?.sha) {
              ok(sha40.test(normalized.sha));
              if (normalized.ready === false) {
                if (d.requestedPendingBuild !== normalized.sha) {
                  d.requestedPendingBuild = normalized.sha;
                  await reply(
                    root,
                    `Merged commit ${normalized.sha.slice(0, 12)} verified; waiting for an installable build before notifying QA.`,
                    undefined,
                    threadChannel,
                  );
                  save(root, d);
                }
              } else if (normalized.sha !== d.requested) {
                // Cross-provider dedup scoped to tracker deployment; release claim if delivery fails.
                const claimed =
                  db
                    .prepare(
                      "INSERT OR IGNORE INTO team_qa_notified(tracker_key,issue,build,tenant,notified_at) VALUES(?,?,?,?,?)",
                    )
                    .run(trackerKey, d.issue, normalized.sha, tenant, lastPollAt).changes === 1;
                if (claimed) {
                  try {
                    if (normalized.buildLabel) registerBuild(normalized.buildLabel, normalized.sha);
                    const buildHint = normalized.buildLabel
                      ? `build ${normalized.buildLabel} (${normalized.sha})`
                      : `merged commit ${normalized.sha}`;
                    await reply(
                      root,
                      `QA requested for ${buildHint}. Confirm an installable build contains it, then use hexy build ${normalized.buildLabel ? `${normalized.buildLabel} ${normalized.sha}` : normalized.sha} and retest each criterion in hexy plan.`,
                      "qa",
                      threadChannel,
                    );
                  } catch (err) {
                    db.prepare(
                      "DELETE FROM team_qa_notified WHERE tracker_key=? AND issue=? AND build=? AND tenant=?",
                    ).run(trackerKey, d.issue, normalized.sha, tenant);
                    throw err;
                  }
                }
                d.requested = normalized.sha;
                d.requestedPendingBuild = undefined;
                save(root, d);
              }
            }
          }
          // Proactive stale-blocker nudges respecting quiet hours and maxNudges.
          if (
            c.nudges &&
            d.assigned &&
            d.state !== "completed" &&
            d.state !== "canceled" &&
            !inQuietHours(lastPollAt, c.nudges.quietStartUtc, c.nudges.quietEndUtc)
          ) {
            const staleMs = c.nudges.staleHours * 3_600_000;
            const referenceTime = d.lastNudgeAt ?? d.updatedAt ?? 0;
            const count = d.nudgeCount ?? 0;
            if (
              referenceTime > 0 &&
              lastPollAt - referenceTime >= staleMs &&
              count < c.nudges.maxNudges
            ) {
              await reply(
                root,
                `Reminder: ${d.identifier ?? d.title} is still waiting on ${d.assigned}.\n${formatSummary(d)}`,
                d.assigned,
                threadChannel,
              );
              d.lastNudgeAt = lastPollAt;
              d.nudgeCount = count + 1;
              save(root, d);
            }
          }
        } catch {
          console.error("Team chat could not refresh a linked issue.");
        }
      }
      // Scheduled daily/weekly risk digest (deduplicated per UTC date+hour slot).
      if (c.scheduledDigest) {
        const dt = new Date(lastPollAt);
        const dayOfWeek = dt.getUTCDay();
        const hour = dt.getUTCHours();
        const daysAllowed =
          !c.scheduledDigest.daysOfWeek || c.scheduledDigest.daysOfWeek.includes(dayOfWeek);
        if (daysAllowed && hour === c.scheduledDigest.hourUtc) {
          const slot = `${dt.toISOString().slice(0, 10)}-${String(hour).padStart(2, "0")}`;
          const reserved =
            db
              .prepare("INSERT OR IGNORE INTO team_digests(tenant,slot,sent_at) VALUES(?,?,?)")
              .run(tenant, slot, lastPollAt).changes === 1;
          if (reserved) {
            const active = listThreads().filter(
              ({ d: item }) => item.state !== "completed" && item.state !== "canceled",
            );
            if (active.length) {
              const targetChannel = c.scheduledDigest.channel ?? c.channel;
              const text = `${digestReport()}\n\n${blockedReport()}`;
              try {
                checkPublication(text, signing, token, trackerSecret);
                if (c.provider === "slack") {
                  const res = await api("/api/chat.postMessage", {
                    channel: targetChannel,
                    text,
                    mrkdwn: false,
                    unfurl_links: false,
                    unfurl_media: false,
                  });
                  ok(res.ok === true && res.channel === targetChannel && timestamp(res.ts));
                } else {
                  const res = await api("/api/v4/posts", {
                    channel_id: targetChannel,
                    message: text,
                  });
                  ok(res.channel_id === targetChannel && id(res.id));
                }
              } catch {
                db.prepare("DELETE FROM team_digests WHERE tenant=? AND slot=?").run(tenant, slot);
                console.error("Team chat could not deliver scheduled digest.");
              }
            }
          }
        }
      }
    } finally {
      busy = false;
    }
  }

  function health() {
    const queued = Number(
      db
        .prepare(
          "SELECT count(*) AS n FROM team_events WHERE tenant=? AND payload IS NOT NULL AND retries>=0 AND retries<5",
        )
        .get(tenant)?.n ?? 0,
    );
    const held = Number(
      db
        .prepare(
          "SELECT count(*) AS n FROM team_events WHERE tenant=? AND payload IS NOT NULL AND retries>=5",
        )
        .get(tenant)?.n ?? 0,
    );
    const threads = Number(
      db.prepare("SELECT count(*) AS n FROM team_threads WHERE tenant=?").get(tenant)?.n ?? 0,
    );
    return {
      provider: c.provider,
      channel: c.channel,
      queued,
      held,
      threads,
      lastPollAt,
    };
  }

  return {
    config: c,
    receive,
    receiveAction,
    receiveSlashCommand,
    receiveWebSocketPost,
    drain,
    poll,
    digest: digestReport,
    blocked: blockedReport,
    health,
    registerBuild,
  };
}

export function teamChatHub(
  db: DatabaseSync,
  input: unknown,
  env: NodeJS.ProcessEnv,
  request: typeof fetch,
  requestQA?: (ticket: Omit<Acceptance, "build">) => QARequestResult,
  hooks?: TeamChatHooks,
) {
  const configs = parseChannelsInput(input);
  const instances: ReturnType<typeof teamChat>[] = [];
  for (const cfg of configs) {
    const instHooks: TeamChatHooks = {
      ...hooks,
      ...(cfg.provider === "slack"
        ? {
            homeSections: (user: string) => {
              const matching = instances.filter(
                (other) =>
                  other.config.provider === "slack" &&
                  other.config.workspace === cfg.workspace &&
                  other.config.app === cfg.app &&
                  Object.hasOwn(other.config.members, user),
              );
              const roles = [...new Set(matching.map((m) => m.config.members[user]!))];
              if (matching.length <= 1) {
                const single = matching[0]!;
                const r = single.config.members[user]!;
                return {
                  role: r,
                  needsMe: single.digest(r),
                  blocked: single.blocked(),
                  active: single.digest(),
                };
              }
              return {
                role: roles.join(" / "),
                needsMe: matching
                  .map((m) => `#${m.config.channel}: ${m.digest(m.config.members[user]!)}`)
                  .join("\n"),
                blocked: matching.map((m) => `#${m.config.channel}: ${m.blocked()}`).join("\n"),
                active: matching.map((m) => `#${m.config.channel}: ${m.digest()}`).join("\n"),
              };
            },
          }
        : {}),
    };
    instances.push(teamChat(db, cfg, env, request, requestQA, instHooks));
  }

  function byProvider(provider: "slack" | "mattermost") {
    return instances.filter((inst) => inst.config.provider === provider);
  }

  function receive(provider: "slack" | "mattermost", raw: string, headers: IncomingHttpHeaders) {
    const list = byProvider(provider);
    ok(list.length > 0);
    let isSlackHome = false;
    if (provider === "slack") {
      try {
        const parsed = JSON.parse(raw) as { event?: { type?: unknown } };
        isSlackHome = parsed?.event?.type === "app_home_opened";
      } catch {
        // Let individual instance validation reject malformed JSON.
      }
    }
    let lastError: unknown;
    let matchedAny = false;
    const homeAppsHandled = new Set<string>();
    for (const inst of list) {
      if (isSlackHome && inst.config.provider === "slack") {
        const appKey = `${inst.config.workspace}:${inst.config.app}`;
        if (homeAppsHandled.has(appKey)) continue;
      }
      try {
        const res = inst.receive(raw, headers);
        matchedAny = true;
        if (isSlackHome && inst.config.provider === "slack") {
          homeAppsHandled.add(`${inst.config.workspace}:${inst.config.app}`);
        }
        if (res && "challenge" in res) return res;
      } catch (err) {
        lastError = err;
      }
    }
    if (!matchedAny) throw lastError ?? new Error("No matching chat channel configuration");
    return {};
  }

  function receiveAction(
    provider: "slack" | "mattermost",
    raw: string,
    headers: IncomingHttpHeaders,
  ) {
    const list = byProvider(provider);
    ok(list.length > 0);
    let lastError: unknown;
    let matchedAny = false;
    for (const inst of list) {
      try {
        const res = inst.receiveAction(raw, headers);
        matchedAny = true;
        if (res && "ok" in res) return res;
      } catch (err) {
        lastError = err;
      }
    }
    if (!matchedAny) throw lastError ?? new Error("No matching chat action configuration");
    return {};
  }

  function receiveSlashCommand(raw: string, headers: IncomingHttpHeaders) {
    const list = byProvider("slack");
    ok(list.length > 0);
    let lastError: unknown;
    for (const inst of list) {
      try {
        return inst.receiveSlashCommand(raw, headers);
      } catch (err) {
        lastError = err;
      }
    }
    throw lastError ?? new Error("No matching Slack configuration");
  }

  async function drain() {
    for (const inst of instances) await inst.drain();
  }

  async function poll() {
    for (const inst of instances) await inst.poll();
  }

  function health() {
    return {
      ok: true,
      channels: instances.map((inst) => inst.health()),
    };
  }

  return {
    instances,
    receive,
    receiveAction,
    receiveSlashCommand,
    drain,
    poll,
    health,
  };
}
