import { https, json, record, secret, send, string } from "./connectors/http.ts";
import { requireValue as ok, positiveId } from "./github/rest.ts";
import { checkPublication } from "./security-scan.ts";
import type { LinearCreateOptions, LinearIssueInfo, LinearUpdatePatch } from "./team-linear.ts";

export type PlanDeskConfig = {
  endpoint: string;
  tenant: string;
  project: string;
  defaultColumn?: string;
  create: boolean;
  tokenEnv?: string;
};

const numericId = /^[1-9]\d{0,12}$/;
const slugIdentifier = /^([A-Z0-9_]{1,32})-([1-9]\d{0,12})$/;

export function parsePlanRef(
  input: string,
  expectedOrigin?: string,
): { id?: string; prefix?: string; sequence?: number } | undefined {
  const trimmed = input.trim();
  if (numericId.test(trimmed)) return { id: trimmed };
  const slug = slugIdentifier.exec(trimmed.toUpperCase());
  if (slug) return { prefix: slug[1], sequence: Number(slug[2]) };
  try {
    const parsed = https(trimmed);
    if (expectedOrigin && parsed.origin !== expectedOrigin) return undefined;
    const m = /\/issues\/([1-9]\d{0,12})(?:\/|$)/.exec(parsed.pathname);
    if (m) return { id: m[1] };
    return undefined;
  } catch {
    return undefined;
  }
}

export function planDesk(c: PlanDeskConfig, env: NodeJS.ProcessEnv, request: typeof fetch) {
  const base = https(c.endpoint);
  ok(c.endpoint === base.origin + base.pathname.replace(/\/$/, ""));
  const prefix = base.origin + base.pathname.replace(/\/$/, "");
  const token = secret(env, c.tokenEnv ?? "CHAT_PLAN");
  const projectNum = Number(c.project);
  ok(
    /^[a-zA-Z0-9_-]{1,128}$/.test(c.tenant) && numericId.test(c.project) && positiveId(projectNum),
  );

  async function rawCall(path: string, body?: object, method?: "GET" | "POST" | "PATCH") {
    const httpMethod = method ?? (body ? "POST" : "GET");
    return json(
      await send(request, `${prefix}${path}`, {
        method: httpMethod,
        headers: {
          "x-api-key": token,
          "Content-Type": "application/json",
        },
        body: body ? JSON.stringify(body) : undefined,
      }),
    );
  }

  async function call(path: string, body?: object, method?: "GET" | "POST" | "PATCH") {
    return record(await rawCall(path, body, method));
  }

  async function callArray(path: string): Promise<unknown[]> {
    const data = await rawCall(path, undefined, "GET");
    ok(Array.isArray(data));
    return data;
  }

  async function loadColumns() {
    const board = await call(`/projects/${c.tenant}`);
    ok(record(board.project).id === projectNum && Array.isArray(board.columns));
    const columns = new Map<number, { name: string; stateType: string }>();
    for (const raw of board.columns) {
      const col = record(raw);
      const cid = Number(col.id);
      if (positiveId(cid)) {
        columns.set(cid, {
          name:
            typeof col.name === "string" && col.name.trim()
              ? col.name.trim().slice(0, 64)
              : String(cid),
          stateType:
            typeof col.stateType === "string" && /^[a-z]{1,32}$/.test(col.stateType)
              ? col.stateType
              : "started",
        });
      }
    }
    return columns;
  }

  function inspect(
    row: Record<string, unknown>,
    columns: Map<number, { name: string; stateType: string }>,
  ): LinearIssueInfo {
    const issueNum = Number(row.id);
    ok(positiveId(issueNum) && Number(row.projectId) === projectNum);
    if (row.shareToken !== undefined) ok(row.shareToken === null);
    const col = columns.get(Number(row.columnId));
    const state = col?.stateType ?? "started";
    const stateName = col?.name;
    const identifier =
      typeof row.identifier === "string" && slugIdentifier.test(row.identifier)
        ? row.identifier
        : positiveId(Number(row.sequenceNumber))
          ? `${c.tenant.toUpperCase()}-${Number(row.sequenceNumber)}`
          : `PLAN-${issueNum}`;
    const info: LinearIssueInfo = {
      id: String(issueNum),
      identifier,
      state,
      ...(stateName ? { stateName } : {}),
      url: `${base.origin}/issues/${issueNum}`,
    };
    if (typeof row.title === "string" && row.title.length <= 300) info.title = row.title;
    if (typeof row.description === "string" && row.description.length <= 24000) {
      info.description = row.description;
    }
    if (Array.isArray(row.labelIds)) {
      info.labelIds = row.labelIds.filter((v) => positiveId(Number(v))).map(String);
    }
    return info;
  }

  async function lookup(ref: string): Promise<LinearIssueInfo | undefined> {
    const parsed = parsePlanRef(ref, base.origin);
    if (!parsed) return undefined;
    if (parsed.prefix !== undefined && parsed.prefix !== c.tenant.toUpperCase()) return undefined;
    const columns = await loadColumns();
    if (parsed.id) {
      try {
        const row = await call(`/issues/${parsed.id}`);
        return inspect(row, columns);
      } catch {
        return undefined;
      }
    }
    if (parsed.sequence !== undefined) {
      const items = await callArray(`/projects/${c.tenant}/issues?limit=100`);
      for (const item of items) {
        const row = record(item);
        if (Number(row.sequenceNumber) === parsed.sequence) return inspect(row, columns);
      }
    }
    return undefined;
  }

  async function search(term: string, max = 5): Promise<LinearIssueInfo[]> {
    const cleaned = term.trim().toLowerCase().slice(0, 120);
    if (!cleaned) return [];
    const columns = await loadColumns();
    const items = await callArray(`/projects/${c.tenant}/issues?limit=100`);
    const matches: LinearIssueInfo[] = [];
    for (const item of items) {
      try {
        const row = record(item);
        const title = typeof row.title === "string" ? row.title.toLowerCase() : "";
        if (!title.includes(cleaned)) continue;
        matches.push(inspect(row, columns));
        if (matches.length >= Math.max(1, Math.min(10, max))) break;
      } catch {
        // Ignore items outside private project scope.
      }
    }
    return matches;
  }

  async function create(
    _id: string,
    title: string,
    description: string,
    options?: LinearCreateOptions,
  ): Promise<LinearIssueInfo> {
    ok(c.create && description.length <= 12000);
    checkPublication(`${title}\n${description}`, token);
    const columns = await loadColumns();
    const payload: Record<string, unknown> = {
      title,
      description,
      ...(c.defaultColumn && numericId.test(c.defaultColumn)
        ? { columnId: Number(c.defaultColumn) }
        : {}),
      ...(options?.labelIds?.length
        ? { labelIds: options.labelIds.filter((l) => numericId.test(l)).map(Number) }
        : {}),
      ...(options?.parentId && numericId.test(options.parentId)
        ? { parentId: Number(options.parentId) }
        : {}),
    };
    const created = await call(`/projects/${c.tenant}/issues`, payload, "POST");
    return inspect(created, columns);
  }

  async function update(issueId: string, patch: LinearUpdatePatch): Promise<LinearIssueInfo> {
    ok(c.create && numericId.test(issueId));
    if (patch.title !== undefined) checkPublication(patch.title, token);
    if (patch.description !== undefined) {
      ok(patch.description.length <= 12000);
      checkPublication(patch.description, token);
    }
    const columns = await loadColumns();
    const payload: Record<string, unknown> = {};
    if (patch.title !== undefined) payload.title = patch.title;
    if (patch.description !== undefined) payload.description = patch.description;
    if (patch.labelIds !== undefined) {
      payload.labelIds = patch.labelIds.filter((l) => numericId.test(l)).map(Number);
    }
    if (patch.stateId !== undefined && numericId.test(patch.stateId)) {
      payload.columnId = Number(patch.stateId);
    }
    const updated = await call(`/issues/${issueId}`, payload, "PATCH");
    return inspect(updated, columns);
  }

  async function comment(issueId: string, body: string): Promise<string> {
    ok(c.create && numericId.test(issueId) && body.trim().length > 0 && body.length <= 6000);
    checkPublication(body, token);
    const created = await call(`/issues/${issueId}/comments`, { body }, "POST");
    return string(String(created.id ?? "ok"));
  }

  async function addLabel(issueId: string, labelId: string): Promise<LinearIssueInfo> {
    ok(c.create && numericId.test(issueId) && numericId.test(labelId));
    const existing = await lookup(issueId);
    ok(existing);
    const merged = [...new Set([...(existing.labelIds ?? []), labelId])];
    return update(existing.id, { labelIds: merged });
  }

  return { lookup, search, create, update, comment, addLabel };
}
