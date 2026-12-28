import { createHash } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { Readable } from "node:stream";
import { object, positiveId } from "../github/rest.ts";
import { mcpBearer, mcpStatus } from "./mcp-status.ts";
import type { Queue } from "./queue.ts";

export type ControlAction = "hold" | "resume" | "retry" | "cancel";

function jobControls(
  q: Queue,
  job: { kind: string; status: string; attempt: number; waitingGate?: boolean },
): ControlAction[] {
  const { kind, status, attempt, waitingGate } = job;
  if (kind === "draft") {
    if (status === "held") return ["resume", "cancel"];
    if (status === "failed") return attempt < q.p.maxAttempts ? ["retry", "cancel"] : ["cancel"];
    if (status === "queued") return waitingGate ? ["cancel"] : ["hold", "cancel"];
    if (status === "running") return ["cancel"];
    return [];
  }
  if (kind === "triage" || kind === "question") {
    if (status === "failed") return attempt < q.p.maxAttempts ? ["retry", "cancel"] : ["cancel"];
    if (["waiting", "queued", "running", "held"].includes(status)) return ["cancel"];
  }
  return [];
}

export function recentJobs(q: Queue, number?: number) {
  // Keep the unfiltered query on the creation-time index. A range on the
  // indexed issue expression would force SQLite to sort all matching jobs.
  const rows = q.db
    .prepare(`SELECT kind,status,created,attempt,
    json_extract(payload,'$.number') AS number, json_extract(payload,'$.stage') AS stage
    FROM work WHERE tenant=? AND revision=? AND kind IN ('draft','question','triage')
    AND json_type(payload,'$.number')='integer' AND CAST(json_extract(payload,'$.number') AS INTEGER)>0
    ${number === undefined ? "" : "AND json_extract(payload,'$.number')=?"}
    ORDER BY created DESC,id LIMIT 51`)
    .all(q.p.tenant, q.p.revision, ...(number === undefined ? [] : [number]));
  return { jobs: rows.slice(0, 50), partial: rows.length > 50 };
}

function recentControlJobs(q: Queue, number?: number) {
  const rows = q.db
    .prepare(`SELECT id,kind,status,created,attempt,
    json_extract(payload,'$.number') AS number,
    json_extract(payload,'$.stage') AS stage,
    json_extract(payload,'$.waitingGate') AS waitingGate
    FROM work WHERE tenant=? AND revision=? AND kind IN ('draft','question','triage')
    AND json_type(payload,'$.number')='integer' AND CAST(json_extract(payload,'$.number') AS INTEGER)>0
    ${number === undefined ? "" : "AND json_extract(payload,'$.number')=?"}
    ORDER BY created DESC,id LIMIT 51`)
    .all(q.p.tenant, q.p.revision, ...(number === undefined ? [] : [number])) as Array<{
    id: string;
    kind: string;
    status: string;
    created: number;
    attempt: number;
    number: number;
    stage: string | null;
    waitingGate: unknown;
  }>;
  return {
    jobs: rows.slice(0, 50).map((row) => ({
      id: row.id,
      kind: row.kind,
      status: row.status,
      attempt: row.attempt,
      created: row.created,
      number: row.number,
      ...(row.kind === "draft" && typeof row.stage === "string" ? { stage: row.stage } : {}),
      controls: jobControls(q, {
        kind: row.kind,
        status: row.status,
        attempt: row.attempt,
        waitingGate: Boolean(row.waitingGate),
      }),
    })),
    partial: rows.length > 50,
  };
}

function windowLimit() {
  let reset = 0;
  let count = 0;
  return () => {
    const now = Date.now();
    if (now >= reset) {
      reset = now + 60000;
      count = 0;
    }
    return ++count <= 120;
  };
}

function parseGrants(raw: string, envName: string) {
  const grants = new Map<string, { tenant: string; expires: number; allow: () => boolean }>();
  try {
    for (const [key, value] of Object.entries(object(JSON.parse(raw)))) {
      const { installation, repoId, expires } = object(value);
      if (
        !/^[a-f0-9]{64}$/.test(key) ||
        !positiveId(installation) ||
        !positiveId(repoId) ||
        !positiveId(expires)
      )
        throw Error();
      grants.set(key, { tenant: `${installation}/${repoId}`, expires, allow: windowLimit() });
    }
  } catch {
    throw Error(`Invalid ${envName}. Check the digest, installation, repoId and expiry.`);
  }
  return grants;
}

function sendJson(
  res: ServerResponse,
  status: number,
  body?: unknown,
  extra?: Record<string, string>,
) {
  const headers: Record<string, string> = {
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    ...extra,
  };
  if (body === undefined) {
    res.writeHead(status, headers).end();
    return;
  }
  headers["Content-Type"] = "application/json";
  res.writeHead(status, headers).end(JSON.stringify(body));
}

async function readJsonBody(
  req: IncomingMessage,
  maxBytes = 16384,
): Promise<{ ok: true; value: Record<string, unknown> } | { ok: false; status: number }> {
  const chunks: Buffer[] = [];
  let total = 0;
  let tooLarge = false;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > maxBytes) {
      tooLarge = true;
      continue;
    }
    chunks.push(buf);
  }
  if (tooLarge) return { ok: false, status: 413 };
  try {
    const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return { ok: false, status: 400 };
    }
    return { ok: true, value: parsed as Record<string, unknown> };
  } catch {
    return { ok: false, status: 400 };
  }
}

export function gatewayMcp(
  raw: string | undefined,
  records: ReadonlyMap<string, { q: Queue; current: () => boolean }>,
) {
  if (!raw) return;
  const grants = parseGrants(raw, "HEXYBOT_MCP_GRANTS");
  // Keep the number of counters bounded by operator configuration. Invalid
  // tokens share one counter and cannot spend an authenticated client's budget.
  const anonymous = windowLimit();
  return async (req: IncomingMessage, res: ServerResponse) => {
    const values = req.headersDistinct.authorization;
    const token = values?.length === 1 ? mcpBearer(values[0]) : undefined;
    const grant = token ? grants.get(createHash("sha256").update(token).digest("hex")) : undefined;
    if (!(grant?.allow ?? anonymous)()) {
      res
        .writeHead(429, { "Cache-Control": "no-store", "Retry-After": "60", Connection: "close" })
        .end();
      return;
    }
    if (!grant || grant.expires <= Date.now()) {
      res
        .writeHead(401, {
          "Cache-Control": "no-store",
          "WWW-Authenticate": 'Bearer realm="HexyBot"',
        })
        .end();
      return;
    }
    const headers = new Headers();
    for (const [name, values] of Object.entries(req.headersDistinct))
      for (const value of values ?? []) headers.append(name, value);
    const init = {
      method: req.method,
      headers,
      ...(req.method === "POST"
        ? { body: Readable.toWeb(req) as ReadableStream<Uint8Array>, duplex: "half" }
        : {}),
    };
    const response = await mcpStatus(new Request("https://gateway.invalid/mcp", init), async () => {
      const record = records.get(grant.tenant);
      if (!record?.q.p.enabled) return 403;
      const { q } = record;
      const active = () => grant.expires > Date.now() && record.current() && !q.stopped();
      if (!active()) return 403;
      return {
        repository: q.p.repo,
        installation: q.p.installation,
        repoId: q.p.repoId,
        readJobs: async (number) => {
          if (!active()) throw Error("Access expired");
          return recentJobs(q, number);
        },
      };
    });
    res.writeHead(response.status, Object.fromEntries(response.headers)).end(await response.text());
  };
}

export function gatewayControl(
  raw: string | undefined,
  records: ReadonlyMap<
    string,
    { q: Queue; current: () => boolean; site?: { drain?: () => void; signal?: () => void } }
  >,
) {
  if (!raw) return;
  const grants = parseGrants(raw, "HEXYBOT_CONTROL_GRANTS");
  const anonymous = windowLimit();
  return async (req: IncomingMessage, res: ServerResponse) => {
    if (req.headers.origin) {
      sendJson(res, 403);
      return;
    }
    if (req.method !== "POST") {
      sendJson(res, 405, undefined, { Allow: "POST" });
      return;
    }
    const values = req.headersDistinct.authorization;
    const token = values?.length === 1 ? mcpBearer(values[0]) : undefined;
    const grant = token ? grants.get(createHash("sha256").update(token).digest("hex")) : undefined;
    if (!(grant?.allow ?? anonymous)()) {
      sendJson(res, 429, undefined, { "Retry-After": "60", Connection: "close" });
      return;
    }
    if (!grant || grant.expires <= Date.now()) {
      sendJson(res, 401, undefined, { "WWW-Authenticate": 'Bearer realm="HexyBot"' });
      return;
    }
    const record = records.get(grant.tenant);
    if (!record?.q.p.enabled) {
      sendJson(res, 403);
      return;
    }
    const { q } = record;
    const active = () => grant.expires > Date.now() && record.current() && !q.stopped();
    if (!active()) {
      sendJson(res, 403);
      return;
    }
    const parsed = await readJsonBody(req);
    if (!parsed.ok) {
      sendJson(res, parsed.status);
      return;
    }
    const body = parsed.value;
    const action = body.action;
    if (action === "status") {
      if (body.number !== undefined && !positiveId(body.number)) {
        sendJson(res, 400, { error: "Invalid issue number" });
        return;
      }
      if (!active()) {
        sendJson(res, 403);
        return;
      }
      const { jobs, partial } = recentControlJobs(
        q,
        typeof body.number === "number" ? body.number : undefined,
      );
      sendJson(res, 200, {
        repository: q.p.repo,
        installation: q.p.installation,
        repoId: q.p.repoId,
        revision: q.p.revision,
        gateway: "active",
        usage: {
          calls: q.cost(),
          limit: q.p.maxCalls,
          micros: q.spending().day,
          failed: q.health().failed,
        },
        jobs,
        partial,
      });
      return;
    }
    if (action !== "hold" && action !== "resume" && action !== "retry" && action !== "cancel") {
      sendJson(res, 400, { error: "Unsupported control action" });
      return;
    }
    if (typeof body.id !== "string" || !/^[a-f0-9]{32}$/.test(body.id)) {
      sendJson(res, 400, { error: "Invalid job id" });
      return;
    }
    if (body.number !== undefined && !positiveId(body.number)) {
      sendJson(res, 400, { error: "Invalid issue number" });
      return;
    }
    if (!active()) {
      sendJson(res, 403);
      return;
    }
    const j = q.get(body.id);
    if (
      !j ||
      j.revision !== q.p.revision ||
      !["draft", "question", "triage"].includes(j.kind) ||
      (typeof body.number === "number" && j.payload.number !== body.number)
    ) {
      sendJson(res, 404, { error: "Job not found" });
      return;
    }
    const allowed = jobControls(q, {
      kind: j.kind,
      status: j.status,
      attempt: j.attempt,
      waitingGate: Boolean(j.payload.waitingGate),
    });
    if (!allowed.includes(action)) {
      sendJson(res, 409, { error: "Action not allowed for current job state" });
      return;
    }
    try {
      if (action === "hold" || action === "resume") {
        const nextStatus = action === "hold" ? "held" : "queued";
        const changed = q.db
          .prepare(
            "UPDATE work SET status=? WHERE tenant=? AND id=? AND revision=? AND status=? AND attempt=? AND kind='draft'",
          )
          .run(nextStatus, q.p.tenant, j.id, q.p.revision, j.status, j.attempt);
        if (changed.changes !== 1) {
          sendJson(res, 409, { error: "Job state changed concurrently" });
          return;
        }
      } else if (action === "retry") {
        q.retry(j.id);
      } else {
        q.cancel(j.id);
      }
    } catch {
      sendJson(res, 409, { error: "Unable to apply control action" });
      return;
    }
    const updated = q.get(j.id);
    if (action === "resume" || action === "retry") {
      record.site?.signal?.();
      record.site?.drain?.();
    }
    sendJson(res, 200, {
      ok: true,
      id: j.id,
      action,
      status: updated?.status ?? "cancelled",
    });
  };
}
