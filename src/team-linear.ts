import { https, json, record, secret, send, string } from "./connectors/http.ts";
import { requireValue as ok } from "./github/rest.ts";
import { checkPublication } from "./security-scan.ts";

export type LinearIssueInfo = {
  id: string;
  identifier: string;
  state: string;
  stateName?: string;
  url?: string;
  title?: string;
  description?: string;
  priority?: number;
  labels?: string[];
  labelIds?: string[];
  assignee?: string;
  parent?: string;
};

export type LinearCreateOptions = {
  priority?: number;
  labelIds?: string[];
  parentId?: string;
  stateId?: string;
  assigneeId?: string;
};

export type LinearUpdatePatch = {
  title?: string;
  description?: string;
  labelIds?: string[];
  priority?: number;
  stateId?: string;
};

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const identifierPattern = /^([A-Z0-9_]{1,32})-([1-9]\d{0,12})$/;

export function parseLinearRef(
  input: string,
): { uuid?: string; identifier?: string; number?: number } | undefined {
  const trimmed = input.trim();
  if (uuidPattern.test(trimmed)) return { uuid: trimmed };
  const direct = identifierPattern.exec(trimmed.toUpperCase());
  if (direct) return { identifier: `${direct[1]}-${direct[2]}`, number: Number(direct[2]) };
  try {
    const url = https(trimmed);
    if (url.hostname !== "linear.app") return undefined;
    const match = /\/issue\/([A-Z0-9_]{1,32}-[1-9]\d{0,12})(?:\/|$)/i.exec(url.pathname);
    if (!match) return undefined;
    const upper = match[1]!.toUpperCase();
    const parts = identifierPattern.exec(upper);
    return parts ? { identifier: upper, number: Number(parts[2]) } : undefined;
  } catch {
    return undefined;
  }
}

export function linearDesk(
  c: { organization: string; team: string; project: string; create: boolean },
  env: NodeJS.ProcessEnv,
  request: typeof fetch,
) {
  const token = secret(env, "CHAT_LINEAR");
  async function query(query: string, variables: object) {
    const result = record(
      await json(
        await send(request, "https://api.linear.app/graphql", {
          method: "POST",
          headers: { Authorization: token, "Content-Type": "application/json" },
          body: JSON.stringify({ query, variables }),
        }),
      ),
    );
    ok(!Object.hasOwn(result, "errors"));
    return record(result.data);
  }
  const fields =
    "id identifier url title description priority team{id visibility} project{id} state{name type} assignee{name} parent{identifier} labels{nodes{id name}}";

  function inspect(value: unknown, expectedId?: string): LinearIssueInfo {
    const issue = record(value),
      team = record(issue.team);
    const issueId = string(issue.id);
    if (expectedId) ok(issueId === expectedId);
    ok(
      team.id === c.team && team.visibility === "private" && record(issue.project).id === c.project,
    );
    const identifier = string(issue.identifier),
      stateObj = record(issue.state),
      state = string(stateObj.type);
    ok(identifierPattern.test(identifier) && /^[a-z]{1,32}$/.test(state));
    const info: LinearIssueInfo = { id: issueId, identifier, state };
    if (typeof stateObj.name === "string" && stateObj.name.trim() && stateObj.name.length <= 64) {
      info.stateName = stateObj.name.trim();
    }
    if (typeof issue.url === "string" && issue.url.length <= 512) {
      try {
        const parsed = https(issue.url);
        if (parsed.hostname === "linear.app") info.url = parsed.href;
      } catch {
        // Ignore untrusted or non-Linear URLs.
      }
    }
    if (typeof issue.title === "string" && issue.title.length <= 300) info.title = issue.title;
    if (typeof issue.description === "string" && issue.description.length <= 24000) {
      info.description = issue.description;
    }
    if (
      typeof issue.priority === "number" &&
      Number.isInteger(issue.priority) &&
      issue.priority >= 0 &&
      issue.priority <= 4
    ) {
      info.priority = issue.priority;
    }
    if (issue.assignee && typeof issue.assignee === "object" && !Array.isArray(issue.assignee)) {
      const name = (issue.assignee as Record<string, unknown>).name;
      if (typeof name === "string" && name.trim() && name.length <= 120)
        info.assignee = name.trim();
    }
    if (issue.parent && typeof issue.parent === "object" && !Array.isArray(issue.parent)) {
      const parentId = (issue.parent as Record<string, unknown>).identifier;
      if (typeof parentId === "string" && identifierPattern.test(parentId)) info.parent = parentId;
    }
    if (issue.labels && typeof issue.labels === "object" && !Array.isArray(issue.labels)) {
      const nodes = (issue.labels as Record<string, unknown>).nodes;
      if (Array.isArray(nodes)) {
        const names: string[] = [];
        const ids: string[] = [];
        for (const node of nodes.slice(0, 30)) {
          if (!node || typeof node !== "object" || Array.isArray(node)) continue;
          const n = node as Record<string, unknown>;
          if (typeof n.name === "string" && n.name.length <= 64) names.push(n.name);
          if (typeof n.id === "string" && n.id.length <= 128) ids.push(n.id);
        }
        info.labels = names;
        info.labelIds = ids;
      }
    }
    return info;
  }

  function verifyScope(data: Record<string, unknown>) {
    const team = record(data.team);
    ok(
      record(data.organization).id === c.organization &&
        team.id === c.team &&
        team.visibility === "private" &&
        record(data.project).id === c.project,
    );
  }

  async function lookup(ref: string): Promise<LinearIssueInfo | undefined> {
    const parsed = parseLinearRef(ref);
    if (!parsed) {
      // Preserve lookup by opaque ID for tests and non-UUID synthetic IDs.
      const data = await query(
        `query($team:String!,$project:String!,$id:ID!){
organization{id} team(id:$team){id visibility} project(id:$project){id}
issues(first:2,includeArchived:true,filter:{id:{eq:$id}}){nodes{${fields}} pageInfo{hasNextPage}}}`,
        { team: c.team, project: c.project, id: ref },
      );
      verifyScope(data);
      const { nodes, pageInfo } = record(data.issues);
      ok(Array.isArray(nodes) && nodes.length <= 1 && record(pageInfo).hasNextPage === false);
      return nodes.length ? inspect(nodes[0], ref) : undefined;
    }
    if (parsed.uuid) {
      const data = await query(
        `query($team:String!,$project:String!,$id:ID!){
organization{id} team(id:$team){id visibility} project(id:$project){id}
issues(first:2,includeArchived:true,filter:{id:{eq:$id}}){nodes{${fields}} pageInfo{hasNextPage}}}`,
        { team: c.team, project: c.project, id: parsed.uuid },
      );
      verifyScope(data);
      const { nodes, pageInfo } = record(data.issues);
      ok(Array.isArray(nodes) && nodes.length <= 1 && record(pageInfo).hasNextPage === false);
      return nodes.length ? inspect(nodes[0], parsed.uuid) : undefined;
    }
    const data = await query(
      `query($team:String!,$project:String!,$num:Float!){
organization{id} team(id:$team){id visibility} project(id:$project){id}
issues(first:5,includeArchived:true,filter:{team:{id:{eq:$team}},project:{id:{eq:$project}},number:{eq:$num}}){nodes{${fields}} pageInfo{hasNextPage}}}`,
      { team: c.team, project: c.project, num: parsed.number },
    );
    verifyScope(data);
    const { nodes } = record(data.issues);
    ok(Array.isArray(nodes));
    for (const node of nodes) {
      const info = inspect(node);
      if (info.identifier === parsed.identifier) return info;
    }
    return undefined;
  }

  async function search(term: string, max = 5): Promise<LinearIssueInfo[]> {
    const cleaned = term.trim().slice(0, 120);
    if (!cleaned) return [];
    const limit = Math.max(1, Math.min(10, max));
    const data = await query(
      `query($team:String!,$project:String!,$term:String!,$first:Int!){
organization{id} team(id:$team){id visibility} project(id:$project){id}
issues(first:$first,filter:{team:{id:{eq:$team}},project:{id:{eq:$project}},title:{containsIgnoreCase:$term}}){nodes{${fields}} pageInfo{hasNextPage}}}`,
      { team: c.team, project: c.project, term: cleaned, first: limit },
    );
    verifyScope(data);
    const { nodes } = record(data.issues);
    ok(Array.isArray(nodes));
    const results: LinearIssueInfo[] = [];
    for (const node of nodes.slice(0, limit)) {
      try {
        results.push(inspect(node));
      } catch {
        // Skip issues that do not strictly match private team/project scope.
      }
    }
    return results;
  }

  async function create(
    id: string,
    title: string,
    description: string,
    options?: LinearCreateOptions,
  ) {
    ok(c.create && description.length <= 12000);
    checkPublication(`${title}\n${description}`, token);
    const input: Record<string, unknown> = {
      id,
      title,
      description,
      teamId: c.team,
      projectId: c.project,
      useDefaultTemplate: false,
    };
    if (options?.priority !== undefined) {
      ok(Number.isInteger(options.priority) && options.priority >= 0 && options.priority <= 4);
      input.priority = options.priority;
    }
    if (options?.labelIds?.length) input.labelIds = options.labelIds;
    if (options?.parentId) input.parentId = options.parentId;
    if (options?.stateId) input.stateId = options.stateId;
    if (options?.assigneeId) input.assigneeId = options.assigneeId;
    const data = await query(
      `mutation($input:IssueCreateInput!){issueCreate(input:$input){success issue{${fields}}}}`,
      { input },
    );
    const result = record(data.issueCreate);
    ok(result.success === true);
    return inspect(result.issue, id);
  }

  async function update(id: string, patch: LinearUpdatePatch) {
    ok(c.create);
    if (patch.title !== undefined) checkPublication(patch.title, token);
    if (patch.description !== undefined) {
      ok(patch.description.length <= 12000);
      checkPublication(patch.description, token);
    }
    const input: Record<string, unknown> = {};
    if (patch.title !== undefined) input.title = patch.title;
    if (patch.description !== undefined) input.description = patch.description;
    if (patch.labelIds !== undefined) input.labelIds = patch.labelIds;
    if (patch.priority !== undefined) {
      ok(Number.isInteger(patch.priority) && patch.priority >= 0 && patch.priority <= 4);
      input.priority = patch.priority;
    }
    if (patch.stateId !== undefined) input.stateId = patch.stateId;
    const data = await query(
      `mutation($id:String!,$input:IssueUpdateInput!){issueUpdate(id:$id,input:$input){success issue{${fields}}}}`,
      { id, input },
    );
    const result = record(data.issueUpdate);
    ok(result.success === true);
    return inspect(result.issue, id);
  }

  async function comment(issueId: string, body: string) {
    ok(c.create && body.trim().length > 0 && body.length <= 6000);
    checkPublication(body, token);
    const data = await query(
      `mutation($input:CommentCreateInput!){commentCreate(input:$input){success comment{id}}}`,
      { input: { issueId, body } },
    );
    const result = record(data.commentCreate);
    ok(result.success === true);
    return string(record(result.comment).id);
  }

  async function addLabel(issueId: string, labelId: string) {
    ok(c.create && labelId.length > 0 && labelId.length <= 128);
    const existing = await lookup(issueId);
    ok(existing);
    const merged = [...new Set([...(existing.labelIds ?? []), labelId])];
    return update(existing.id, { labelIds: merged });
  }

  return { lookup, search, create, update, comment, addLabel };
}
