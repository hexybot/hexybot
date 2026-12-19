import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { object, requireValue as ok, positiveId, sameName } from "./github/rest.ts";

type Env = {
  HEXYBOT_WEBHOOK_SECRET?: string;
  HEXYBOT_ROUTES?: string;
  RECEIPTS: { getByName(name: string): { fetch(request: Request): Promise<Response> } };
};
type Sql = {
  exec(query: string, ...bindings: (string | number)[]): { rowsWritten: number };
};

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
  const allowed = new Map<string, string>();
  for (const entry of entries) {
    const { installation, repoId, repo } = object(entry);
    ok(
      positiveId(installation) &&
        positiveId(repoId) &&
        typeof repo === "string" &&
        /^[\w-]+\/[\w.-]+$/.test(repo) &&
        !repo.includes(".."),
    );
    const tenant = `${installation}/${repoId}`;
    ok(!allowed.has(tenant));
    allowed.set(tenant, repo);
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
  if (event !== "issues") return reply(204);
  let tenant: string;
  let issue: number;
  let action: string;
  let repo: string;
  try {
    const data = object(JSON.parse(raw.toString("utf8")));
    if (typeof data.action !== "string" || !issues.has(data.action)) return reply(204);
    const repository = object(data.repository);
    const installation = object(data.installation).id;
    const number = object(data.issue).number;
    ok(
      positiveId(installation) &&
        positiveId(repository.id) &&
        positiveId(number) &&
        typeof repository.full_name === "string",
    );
    tenant = `${installation}/${repository.id}`;
    issue = number;
    action = data.action;
    repo = repository.full_name;
  } catch {
    return reply(400);
  }
  let configured: string | undefined;
  try {
    configured = targets(env.HEXYBOT_ROUTES).get(tenant);
  } catch {
    console.warn("Native intake route configuration is invalid.");
    return reply(503);
  }
  if (!configured || !sameName(configured, repo)) return reply(204);
  try {
    const result = await env.RECEIPTS.getByName(tenant).fetch(
      new Request("https://receipt.internal/", {
        method: "POST",
        body: JSON.stringify({
          issue,
          action,
          hash: createHash("sha256").update(raw).digest("hex"),
        }),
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
  constructor(ctx: { storage: { sql: Sql } }) {
    this.sql = ctx.storage.sql;
    this.sql.exec(`CREATE TABLE IF NOT EXISTS receipts (
      hash TEXT PRIMARY KEY,
      issue INTEGER NOT NULL,
      action TEXT NOT NULL,
      received INTEGER NOT NULL
    ); CREATE INDEX IF NOT EXISTS receipts_received ON receipts(received);`);
  }

  async fetch(req: Request) {
    if (req.method !== "POST" || new URL(req.url).pathname !== "/") return reply(404);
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
}

export default { fetch: nativeIntake };
