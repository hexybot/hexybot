import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { appPattern } from "./app-identity.ts";
import { json } from "./connectors/http.ts";
import { AppInstallationAccessError, mintAppToken, revokeAppToken } from "./github/app.ts";
import { freshApprovalComment } from "./github/approval-comment.ts";
import { object, requireValue as ok, positiveId, sameName } from "./github/rest.ts";

type Env = {
  HEXYBOT_WEBHOOK_SECRET?: string;
  HEXYBOT_ROUTES?: string;
  HEXYBOT_APP_ID?: string;
  HEXYBOT_GATEWAY_ACTOR?: string;
  HEXYBOT_PRIVATE_KEY?: string;
  RECEIPTS: { getByName(name: string): { fetch(request: Request): Promise<Response> } };
};
type Sql = {
  exec(
    query: string,
    ...bindings: (string | number | null)[]
  ): {
    rowsWritten: number;
    toArray(): Record<string, unknown>[];
  };
};

type DraftRoute = { owners: number[] };
type Route = {
  installation: number;
  repoId: number;
  repo: string;
  draft?: DraftRoute;
  inboxKey?: string;
};
const approval = appPattern(/^@hexybot approve [a-f0-9]{64}$/);
const issues = new Set(["opened", "edited", "reopened"]);
const retentionMs = 7 * 24 * 60 * 60 * 1000;
const maxBody = 1024 * 1024;
const reply = (status: number) => new Response(null, { status });

async function readBody(body: ReadableStream<Uint8Array>) {
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) return Buffer.concat(chunks, bytes);
    bytes += value.byteLength;
    if (bytes > maxBody) {
      void reader.cancel().catch(() => {});
      return;
    }
    chunks.push(value);
  }
}

function targets(raw: string | undefined) {
  const entries: unknown = JSON.parse(raw ?? "[]");
  ok(Array.isArray(entries) && entries.length > 0 && entries.length <= 200);
  const allowed = new Map<string, Route>();
  const keys = new Set<string>();
  for (const entry of entries) {
    const { installation, repoId, repo, draft, inboxKey } = object(entry);
    if (inboxKey !== undefined) {
      ok(typeof inboxKey === "string" && /^[a-f0-9]{64}$/.test(inboxKey) && !keys.has(inboxKey));
      keys.add(inboxKey);
    }
    ok(
      positiveId(installation) &&
        positiveId(repoId) &&
        typeof repo === "string" &&
        /^[\w-]+\/[\w.-]+$/.test(repo) &&
        !repo.includes(".."),
    );
    const tenant = `${installation}/${repoId}`;
    ok(!allowed.has(tenant));
    let rule: DraftRoute | undefined;
    if (draft !== undefined) {
      const { owners } = object(draft);
      ok(
        Array.isArray(owners) &&
          owners.length > 0 &&
          owners.length <= 50 &&
          owners.every(positiveId) &&
          new Set(owners).size === owners.length,
      );
      rule = { owners };
    }
    allowed.set(tenant, { installation, repoId, repo, inboxKey, draft: rule });
  }
  return allowed;
}

const reviewEvents = new Set([
  "pull_request",
  "pull_request_review",
  "pull_request_review_comment",
  "pull_request_review_thread",
  "check_run",
  "check_suite",
]);

async function pollInbox(req: Request, tenant: string, env: Env) {
  try {
    const key = targets(env.HEXYBOT_ROUTES).get(tenant)?.inboxKey;
    const token = /^Bearer ([a-f0-9]{64})$/.exec(req.headers.get("authorization") ?? "")?.[1];
    if (!key || !token || !timingSafeEqual(Buffer.from(key), Buffer.from(token))) return reply(401);
    if (!req.body) return reply(400);
    const raw = await readBody(req.body);
    if (!raw || raw.length > 4096) return reply(413);
    let ack: unknown, timers: unknown;
    try {
      ({ ack, timers = [] } = object(JSON.parse(raw.toString())));
    } catch {
      return reply(400);
    }
    if (
      !Array.isArray(timers) ||
      timers.length > 20 ||
      !timers.every(
        (pair) =>
          Array.isArray(pair) &&
          pair.length === 2 &&
          positiveId(pair[0]) &&
          (pair[1] === 0 || (positiveId(pair[1]) && pair[1] <= Date.now() + 7200000)),
      ) ||
      !Array.isArray(ack) ||
      ack.length > 50 ||
      !ack.every((x) => typeof x === "string" && /^[a-f0-9]{64}$/.test(x))
    )
      return reply(400);
    return await env.RECEIPTS.getByName(tenant).fetch(
      new Request("https://receipt.internal/poll", {
        method: "POST",
        body: JSON.stringify({ ack, timers }),
      }),
    );
  } catch {
    return reply(503);
  }
}

function pullNumber(event: string, data: Record<string, unknown>, repoId: unknown) {
  if (event === "issue_comment") return object(data.issue).number;
  if (event === "check_run" || event === "check_suite") {
    const pulls = object(data[event]).pull_requests;
    if (data.action !== "completed" || !Array.isArray(pulls) || pulls.length !== 1) return;
    return object(pulls[0]).number;
  }
  const pr = object(data.pull_request);
  if (!pr.head || !pr.base) return;
  const head = object(pr.head);
  if (!head.repo || object(head.repo).id !== repoId || object(object(pr.base).repo).id !== repoId)
    return;
  return pr.number;
}

export async function nativeIntake(req: Request, env: Env) {
  const path = new URL(req.url).pathname;
  if (req.method === "GET" && path === "/healthz")
    return new Response("ok\n", { headers: { "cache-control": "no-store" } });
  const inbox = /^\/inbox\/([1-9]\d*\/[1-9]\d*)$/.exec(path);
  if (req.method === "POST" && inbox?.[1]) return pollInbox(req, inbox[1], env);
  if (req.method !== "POST" || path !== "/github") return reply(404);
  const secret = env.HEXYBOT_WEBHOOK_SECRET;
  if (!secret || secret.length < 32) return reply(503);
  const signature = req.headers.get("x-hub-signature-256");
  if (!signature || !/^sha256=[a-f0-9]{64}$/.test(signature) || !req.body) return reply(401);
  let raw: Buffer | undefined;
  try {
    raw = await readBody(req.body);
  } catch {
    return reply(400);
  }
  if (!raw) return reply(413);
  const expected = createHmac("sha256", secret).update(raw).digest();
  if (!timingSafeEqual(expected, Buffer.from(signature.slice(7), "hex"))) return reply(401);
  const event = req.headers.get("x-github-event");
  if (!event || (event !== "issues" && event !== "issue_comment" && !reviewEvents.has(event)))
    return reply(204);
  if (reviewEvents.has(event) && !env.HEXYBOT_ROUTES) return reply(204);
  let review = false;
  let receipt: { tenant: string; repo: string; issue: number; action: string };
  let comment: { id: number; owner: number } | undefined;
  try {
    const data = object(JSON.parse(raw.toString("utf8")));
    if (typeof data.action !== "string") return reply(204);
    if (
      event === "issues"
        ? !issues.has(data.action)
        : event === "issue_comment" && data.action !== "created"
    )
      return reply(204);
    const repository = object(data.repository);
    const installation = object(data.installation).id;
    review =
      reviewEvents.has(event) || (event === "issue_comment" && !!object(data.issue).pull_request);
    const issue = review ? { number: pullNumber(event, data, repository.id) } : object(data.issue);
    if (review && (!env.HEXYBOT_ROUTES || !positiveId(issue.number))) return reply(204);
    ok(
      positiveId(installation) &&
        positiveId(repository.id) &&
        positiveId(issue.number) &&
        typeof repository.full_name === "string",
    );
    receipt = {
      tenant: `${installation}/${repository.id}`,
      issue: issue.number,
      action: data.action,
      repo: repository.full_name,
    };
    if (!review && event === "issue_comment") {
      const value = object(data.comment);
      const user = object(value.user);
      if (
        issue.state !== "open" ||
        issue.pull_request ||
        !positiveId(value.id) ||
        !positiveId(user.id) ||
        user.type !== "User" ||
        typeof value.body !== "string" ||
        !approval.test(value.body) ||
        !freshApprovalComment(value.created_at)
      )
        return reply(204);
      comment = { id: value.id, owner: user.id };
    }
  } catch {
    return reply(400);
  }
  let configured: Route | undefined;
  try {
    configured = targets(env.HEXYBOT_ROUTES).get(receipt.tenant);
  } catch {
    console.warn("Native intake route configuration is invalid.");
    return reply(503);
  }
  if (!configured || !sameName(configured.repo, receipt.repo)) return reply(204);
  if (review && !configured.inboxKey) return reply(204);
  if (comment && !configured.draft?.owners.includes(comment.owner)) return reply(204);
  try {
    const body = comment
      ? { issue: receipt.issue, comment: comment.id }
      : {
          issue: receipt.issue,
          action: review ? "review" : receipt.action,
          hash: createHash("sha256").update(raw).digest("hex"),
        };
    const result = await env.RECEIPTS.getByName(receipt.tenant).fetch(
      new Request(comment ? "https://receipt.internal/draft" : "https://receipt.internal/", {
        method: "POST",
        body: JSON.stringify(body),
      }),
    );
    if (result.status === 201) return reply(202);
    if (result.status === 204) return reply(204);
  } catch {
    // The exception may contain request details. Emit a fixed message below.
  }
  console.warn("Native intake receipt storage failed.");
  return reply(503);
}

export class ReceiptStore {
  private readonly sql: Sql;
  private readonly wake?: (time: number) => Promise<void>;
  private readonly tenant?: string;
  private readonly env?: Env;
  private readonly transport: typeof fetch;
  constructor(
    ctx: { storage: { sql: Sql; setAlarm?(time: number): Promise<void> }; id?: { name?: string } },
    env?: Env,
    transport: typeof fetch = fetch,
  ) {
    this.sql = ctx.storage.sql;
    this.wake = ctx.storage.setAlarm?.bind(ctx.storage);
    this.tenant = ctx.id?.name;
    this.env = env;
    this.transport = transport;
    this.sql.exec(`CREATE TABLE IF NOT EXISTS receipts (
      hash TEXT PRIMARY KEY,
      issue INTEGER NOT NULL,
      action TEXT NOT NULL,
      received INTEGER NOT NULL
    ); CREATE INDEX IF NOT EXISTS receipts_received ON receipts(received);
    CREATE TABLE IF NOT EXISTS pr_timers(pr INTEGER PRIMARY KEY,due INTEGER NOT NULL); CREATE INDEX IF NOT EXISTS pr_due ON pr_timers(due); CREATE TABLE IF NOT EXISTS pr_inbox (
      hash TEXT PRIMARY KEY, pr INTEGER NOT NULL, received INTEGER NOT NULL, done INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS pr_pending ON pr_inbox(done,received);
    CREATE INDEX IF NOT EXISTS pr_received ON pr_inbox(received);
    CREATE TABLE IF NOT EXISTS draft_dispatches (
      comment INTEGER PRIMARY KEY,
      issue INTEGER NOT NULL,
      started INTEGER NOT NULL,
      accepted INTEGER NOT NULL DEFAULT 0,
      run INTEGER
    ); CREATE INDEX IF NOT EXISTS draft_dispatches_started ON draft_dispatches(started);`);
  }

  async alarm() {
    const now = Date.now();
    for (const { pr, due } of this.sql
      .exec("SELECT pr,due FROM pr_timers WHERE due<=? ORDER BY due LIMIT 50", now)
      .toArray()) {
      ok(positiveId(pr) && positiveId(due));
      const hash = createHash("sha256").update(`timer/${pr}/${due}`).digest("hex");
      this.sql.exec(
        "INSERT OR IGNORE INTO pr_inbox(hash,pr,received) VALUES(?,?,?)",
        hash,
        pr,
        now,
      );
      this.sql.exec("DELETE FROM pr_timers WHERE pr=?", pr);
    }
    const next = this.sql
      .exec("SELECT due FROM pr_timers WHERE due>? ORDER BY due LIMIT 1", 0)
      .toArray()[0]?.due;
    if (positiveId(next)) await this.wake?.(Math.max(next, now + 1000));
  }

  async fetch(req: Request) {
    const path = new URL(req.url).pathname;
    if (req.method !== "POST") return reply(404);
    if (path === "/poll") {
      const { ack, timers = [] } = object(await req.json());
      ok(Array.isArray(ack) && Array.isArray(timers));
      for (const [pr, due] of timers) {
        if (due) this.sql.exec("INSERT OR REPLACE INTO pr_timers VALUES(?,?)", pr, due);
        else this.sql.exec("DELETE FROM pr_timers WHERE pr=?", pr);
      }
      if (timers.length || !this.wake) await this.alarm();
      this.sql.exec("DELETE FROM pr_inbox WHERE received < ?", Date.now() - retentionMs);
      for (const hash of ack) this.sql.exec("UPDATE pr_inbox SET done=1 WHERE hash=?", hash);
      return Response.json(
        this.sql
          .exec("SELECT pr,hash FROM pr_inbox WHERE done=0 ORDER BY received,rowid LIMIT ?", 50)
          .toArray(),
        { headers: { "cache-control": "no-store" } },
      );
    }
    if (path === "/draft") return this.dispatchDraft(req);
    if (path !== "/") return reply(404);
    const { hash, issue, action } = object(await req.json());
    if (
      typeof hash !== "string" ||
      !/^[a-f0-9]{64}$/.test(hash) ||
      !positiveId(issue) ||
      typeof action !== "string" ||
      (action !== "review" && !issues.has(action))
    )
      return reply(400);
    const now = Date.now();
    if (action === "review") {
      this.sql.exec("DELETE FROM pr_inbox WHERE received < ?", now - retentionMs);
      const insert = this.sql.exec(
        "INSERT OR IGNORE INTO pr_inbox(hash,pr,received) VALUES(?,?,?)",
        hash,
        issue,
        now,
      );
      return reply(insert.rowsWritten ? 201 : 204);
    }
    this.sql.exec("DELETE FROM receipts WHERE received < ?", now - retentionMs);
    const insert = this.sql.exec(
      "INSERT OR IGNORE INTO receipts (hash,issue,action,received) VALUES (?,?,?,?)",
      hash,
      issue,
      action,
      now,
    );
    return reply(insert.rowsWritten > 0 ? 201 : 204);
  }

  private async dispatchDraft(req: Request) {
    const { issue, comment } = object(await req.json());
    if (!positiveId(issue) || !positiveId(comment)) return reply(400);
    const route = this.env && targets(this.env.HEXYBOT_ROUTES).get(this.tenant ?? "");
    const app = Number(this.env?.HEXYBOT_APP_ID);
    const key = this.env?.HEXYBOT_PRIVATE_KEY;
    const actor = this.env?.HEXYBOT_GATEWAY_ACTOR;
    if (!route?.draft || !positiveId(app) || !key || !actor || !/^[a-z\d-]+\[bot\]$/i.test(actor))
      return reply(503);

    const now = Date.now();
    this.sql.exec("DELETE FROM draft_dispatches WHERE started < ?", now - retentionMs);
    const [existing] = this.sql
      .exec("SELECT issue, started, accepted FROM draft_dispatches WHERE comment=?", comment)
      .toArray();
    if (existing && existing.issue !== issue) return reply(400);
    if (existing?.accepted === 1) return reply(204);

    const transport = this.transport;
    const request: typeof fetch = (url, init) => {
      const headers = new Headers(init?.headers);
      headers.set("user-agent", "HexyBot-Native-Gateway");
      return transport(url, { ...init, headers });
    };
    let token: string | undefined;
    try {
      token = await mintAppToken(
        app,
        route.installation,
        route.repoId,
        key,
        {
          actions: "write",
        },
        request,
      );
      const api = (path: string, body?: object) =>
        request(`https://api.github.com/repos/${route.repo}${path}`, {
          method: body ? "POST" : "GET",
          redirect: "error",
          signal: AbortSignal.timeout(10000),
          headers: {
            Authorization: `Bearer ${token}`,
            Accept: "application/vnd.github+json",
            "Content-Type": "application/json",
            "X-GitHub-Api-Version": "2026-03-10",
          },
          body: body && JSON.stringify(body),
        });
      const workflow = "/actions/workflows/hosted-draft.yml";
      if (existing) {
        ok(positiveId(existing.started));
        const query = new URLSearchParams({
          event: "workflow_dispatch",
          created: `>=${new Date(existing.started - 1000).toISOString()}`,
          per_page: "100",
        });
        const response = await api(`${workflow}/runs?${query}`);
        const { workflow_runs: runs } = object(await json(response));
        ok(!response.headers.get("link")?.includes('rel="next"') && Array.isArray(runs));
        const candidates = runs
          .map(object)
          .filter(
            (run) =>
              run.event === "workflow_dispatch" &&
              run.display_title === `HexyBot gateway approval ${comment}` &&
              sameName(object(run.actor).login, actor),
          );
        ok(candidates.length === 1 && positiveId(candidates[0]?.id));
        this.confirmDispatch(comment, candidates[0].id);
        return reply(204);
      }

      const repository = object(await json(await api("")));
      const branch = repository.default_branch;
      ok(
        repository.id === route.repoId &&
          sameName(repository.full_name, route.repo) &&
          typeof branch === "string" &&
          branch.length <= 240 &&
          /^[\w-]+(?:[./][\w-]+)*$/.test(branch),
      );
      // Claim immediately before the only outbound write. Preflight failures
      // can retry. A lost dispatch response is reconciled before any acknowledgement.
      const claim = this.sql.exec(
        "INSERT OR IGNORE INTO draft_dispatches (comment,issue,started) VALUES (?,?,?)",
        comment,
        issue,
        Date.now(),
      );
      if (!claim.rowsWritten) return reply(503);
      const response = await api(`${workflow}/dispatches`, {
        ref: `refs/heads/${branch}`,
        inputs: { issue: String(issue), gateway_comment: String(comment) },
      });
      if (response.status === 204) {
        this.confirmDispatch(comment, null);
      } else {
        const run = object(await json(response)).workflow_run_id;
        ok(response.status === 200 && positiveId(run));
        this.confirmDispatch(comment, run);
      }
      return reply(201);
    } catch (error) {
      console.warn(
        error instanceof AppInstallationAccessError
          ? error.message
          : "Native gateway could not confirm the Actions dispatch.",
      );
      return reply(503);
    } finally {
      if (token) await revokeAppToken(token, request).catch(() => {});
    }
  }

  private confirmDispatch(comment: number, run: number | null) {
    this.sql.exec("UPDATE draft_dispatches SET accepted=1, run=? WHERE comment=?", run, comment);
  }
}

export default { fetch: nativeIntake };
