import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { json } from "./connectors/http.ts";
import { mintAppToken, revokeAppToken } from "./github/app.ts";
import { object, requireValue as ok, positiveId, sameName } from "./github/rest.ts";

type Env = {
  HEXYBOT_WEBHOOK_SECRET?: string;
  HEXYBOT_ROUTES?: string;
  HEXYBOT_APP_ID?: string;
  HEXYBOT_PRIVATE_KEY?: string;
  RECEIPTS: { getByName(name: string): { fetch(request: Request): Promise<Response> } };
};
type Sql = {
  exec(query: string, ...bindings: (string | number)[]): { rowsWritten: number };
};

type DraftRoute = { ref: string; owners: number[] };
type Route = { installation: number; repoId: number; repo: string; draft?: DraftRoute };
const approval = /^@hexybot approve [a-f0-9]{64}$/;
const approvalAgeMs = 24 * 60 * 60 * 1000;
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
  for (const entry of entries) {
    const { installation, repoId, repo, draft } = object(entry);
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
      const { ref, owners } = object(draft);
      ok(
        typeof ref === "string" &&
          ref.length <= 160 &&
          /^[\w-]+(?:[./][\w-]+)*$/.test(ref) &&
          Array.isArray(owners) &&
          owners.length > 0 &&
          owners.length <= 50 &&
          owners.every(positiveId) &&
          new Set(owners).size === owners.length,
      );
      rule = { ref, owners };
    }
    allowed.set(tenant, { installation, repoId, repo, draft: rule });
  }
  return allowed;
}

export async function nativeIntake(req: Request, env: Env) {
  const path = new URL(req.url).pathname;
  if (req.method === "GET" && path === "/healthz")
    return new Response("ok\n", { headers: { "cache-control": "no-store" } });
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
  if (event !== "issues" && event !== "issue_comment") return reply(204);
  let receipt: { tenant: string; repo: string; issue: number; action: string };
  let comment: { id: number; owner: number } | undefined;
  try {
    const data = object(JSON.parse(raw.toString("utf8")));
    if (typeof data.action !== "string") return reply(204);
    if (event === "issues" ? !issues.has(data.action) : data.action !== "created")
      return reply(204);
    const repository = object(data.repository);
    const installation = object(data.installation).id;
    const issue = object(data.issue);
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
    if (event === "issue_comment") {
      const value = object(data.comment);
      const user = object(value.user);
      const created = typeof value.created_at === "string" ? Date.parse(value.created_at) : NaN;
      const now = Date.now();
      if (
        issue.state !== "open" ||
        issue.pull_request ||
        !positiveId(value.id) ||
        !positiveId(user.id) ||
        user.type !== "User" ||
        typeof value.body !== "string" ||
        !approval.test(value.body) ||
        !(created > now - approvalAgeMs && created <= now)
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
  if (comment && !configured.draft?.owners.includes(comment.owner)) return reply(204);
  try {
    const body = comment
      ? { issue: receipt.issue, comment: comment.id }
      : {
          issue: receipt.issue,
          action: receipt.action,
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
  private readonly tenant?: string;
  private readonly env?: Env;
  private readonly transport: typeof fetch;
  constructor(
    ctx: { storage: { sql: Sql }; id?: { name?: string } },
    env?: Env,
    transport: typeof fetch = fetch,
  ) {
    this.sql = ctx.storage.sql;
    this.tenant = ctx.id?.name;
    this.env = env;
    this.transport = transport;
    this.sql.exec(`CREATE TABLE IF NOT EXISTS receipts (
      hash TEXT PRIMARY KEY,
      issue INTEGER NOT NULL,
      action TEXT NOT NULL,
      received INTEGER NOT NULL
    ); CREATE INDEX IF NOT EXISTS receipts_received ON receipts(received);
    CREATE TABLE IF NOT EXISTS draft_dispatches (
      comment INTEGER PRIMARY KEY,
      issue INTEGER NOT NULL,
      started INTEGER NOT NULL,
      run INTEGER
    ); CREATE INDEX IF NOT EXISTS draft_dispatches_started ON draft_dispatches(started);`);
  }

  async fetch(req: Request) {
    const path = new URL(req.url).pathname;
    if (req.method !== "POST") return reply(404);
    if (path === "/draft") return this.dispatchDraft(req);
    if (path !== "/") return reply(404);
    const { hash, issue, action } = object(await req.json());
    if (
      typeof hash !== "string" ||
      !/^[a-f0-9]{64}$/.test(hash) ||
      !positiveId(issue) ||
      typeof action !== "string" ||
      !issues.has(action)
    )
      return reply(400);
    const now = Date.now();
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
    if (!route?.draft || !positiveId(app) || !key) return reply(503);

    const now = Date.now();
    this.sql.exec("DELETE FROM draft_dispatches WHERE started < ?", now - retentionMs);
    const claim = this.sql.exec(
      "INSERT OR IGNORE INTO draft_dispatches (comment,issue,started) VALUES (?,?,?)",
      comment,
      issue,
      now,
    );
    if (!claim.rowsWritten) return reply(204);

    const request: typeof fetch = (url, init) => {
      const headers = new Headers(init?.headers);
      headers.set("user-agent", "HexyBot-Native-Gateway");
      return this.transport(url, { ...init, headers });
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
    } catch {
      this.sql.exec("DELETE FROM draft_dispatches WHERE comment=?", comment);
      console.warn("Native gateway could not obtain Actions access.");
      return reply(503);
    }
    try {
      const response = await request(
        `https://api.github.com/repos/${route.repo}/actions/workflows/hosted-draft.yml/dispatches`,
        {
          method: "POST",
          redirect: "error",
          signal: AbortSignal.timeout(10000),
          headers: {
            Authorization: `Bearer ${token}`,
            Accept: "application/vnd.github+json",
            "Content-Type": "application/json",
            "X-GitHub-Api-Version": "2026-03-10",
          },
          body: JSON.stringify({
            ref: route.draft.ref,
            inputs: { issue: String(issue), gateway_comment: String(comment) },
          }),
        },
      );
      if (response.status !== 200) {
        await response.body?.cancel();
        throw new Error();
      }
      const run = object(await json(response)).workflow_run_id;
      ok(positiveId(run));
      this.sql.exec("UPDATE draft_dispatches SET run=? WHERE comment=?", run, comment);
      return reply(201);
    } catch {
      console.warn("Native gateway could not confirm the Actions dispatch.");
      return reply(503);
    } finally {
      await revokeAppToken(token, request).catch(() => {});
    }
  }
}

export default { fetch: nativeIntake };
