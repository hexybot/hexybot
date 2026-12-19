import { createHash } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { Readable } from "node:stream";
import { positiveId } from "../github/rest.ts";
import { mcpStatus } from "./mcp-status.ts";
import type { Queue } from "./queue.ts";

export function recentJobs(q: Queue, number?: number) {
  const rows = q.db
    .prepare(`SELECT kind,status,created,attempt,
    json_extract(payload,'$.number') AS number, json_extract(payload,'$.stage') AS stage
    FROM work WHERE tenant=? AND revision=? AND kind IN ('draft','question','triage')
    AND json_type(payload,'$.number')='integer' AND json_extract(payload,'$.number')>0
    AND (? IS NULL OR json_extract(payload,'$.number')=?)
    ORDER BY created DESC,id LIMIT 51`)
    .all(q.p.tenant, q.p.revision, number ?? null, number ?? null);
  return { jobs: rows.slice(0, 50), partial: rows.length > 50 };
}

export async function gatewayMcp(
  req: IncomingMessage,
  res: ServerResponse,
  source: NodeJS.ProcessEnv,
  records: ReadonlyMap<string, { q: Queue; current: () => boolean }>,
) {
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
  const response = await mcpStatus(
    new Request("https://gateway.invalid/mcp", init),
    async (token) => {
      const hash = createHash("sha256").update(token).digest("hex");
      const grant = JSON.parse(source.HEXYBOT_MCP_GRANTS ?? "{}")?.[hash];
      if (
        !positiveId(grant?.installation) ||
        !positiveId(grant.repoId) ||
        !Number.isSafeInteger(grant.expires) ||
        grant.expires <= Date.now()
      )
        return 401;
      const record = records.get(grant.installation + "/" + grant.repoId);
      if (!record?.q.p.enabled || !record.current() || record.q.stopped()) return 403;
      const { q } = record;
      return {
        repository: q.p.repo,
        installation: q.p.installation,
        repoId: q.p.repoId,
        readJobs: async (number) => recentJobs(q, number),
      };
    },
  );
  res.writeHead(response.status, Object.fromEntries(response.headers)).end(await response.text());
}
