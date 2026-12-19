import { createHash } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { Readable } from "node:stream";
import { object, positiveId } from "../github/rest.ts";
import { mcpBearer, mcpStatus } from "./mcp-status.ts";
import type { Queue } from "./queue.ts";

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

export function gatewayMcp(
  raw: string | undefined,
  records: ReadonlyMap<string, { q: Queue; current: () => boolean }>,
) {
  if (!raw) return;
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
    throw Error("Invalid HEXYBOT_MCP_GRANTS. Check the digest, installation, repoId and expiry.");
  }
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
