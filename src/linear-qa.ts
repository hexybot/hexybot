import { createHash } from "node:crypto";
import { record } from "./connectors/http.ts";
import { positiveId } from "./github/rest.ts";

type IssueInput = { id: string; teamId: string; title: string; description: string };

export type QaProvider = {
  repository(): Promise<unknown>;
  scope(teamId: string): Promise<unknown>;
  lookup(issueId: string): Promise<unknown>;
  create(input: IssueInput): Promise<unknown>;
};

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

function requireQa(condition: unknown): asserts condition {
  if (!condition) throw new Error("Linear QA intake rejected.");
}

function privateRepository(value: unknown, id: number) {
  const repo = record(value);
  requireQa(repo.id === id && repo.private === true && repo.visibility === "private");
}

function privateTeam(value: unknown, id: string) {
  const team = record(value);
  requireQa(team.id === id && team.visibility === "private");
}

function requestText(value: unknown, max: number) {
  requireQa(typeof value === "string" && value.trim() && Buffer.byteLength(value) <= max);
  requireQa(!/\p{Cc}/u.test(value.replaceAll(/[\t\r\n]/g, "")));
  return value.trim();
}

function issueId(repositoryId: number, organizationId: string, requestId: string) {
  const hex = createHash("sha256")
    .update(JSON.stringify(["hexybot-linear-qa-v1", repositoryId, organizationId, requestId]))
    .digest("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

export async function linearQa(eventValue: unknown, policyValue: unknown, provider: QaProvider) {
  const { repositoryId, staffIds, organizationId, teamId } = record(policyValue);
  requireQa(
    positiveId(repositoryId) &&
      Array.isArray(staffIds) &&
      staffIds.length >= 1 &&
      staffIds.length <= 100 &&
      staffIds.every(positiveId) &&
      typeof organizationId === "string" &&
      uuid.test(organizationId) &&
      typeof teamId === "string" &&
      uuid.test(teamId),
  );
  const event = record(eventValue);
  requireQa(event.action === "hexybot-linear-qa");
  privateRepository(event.repository, repositoryId);
  const sender = record(event.sender);
  requireQa(sender.type === "User" && positiveId(sender.id) && staffIds.includes(sender.id));
  const payload = record(event.client_payload);
  requireQa(Object.keys(payload).length === 3);
  const requestId = payload.request_id;
  requireQa(typeof requestId === "string" && /^[a-z0-9][a-z0-9_-]{0,63}$/.test(requestId));
  const title = requestText(payload.title, 200);
  requireQa(!/[\r\n\t]/u.test(title));
  const description = requestText(payload.description, 8192);

  await validateScope(repositoryId, teamId);
  const id = issueId(repositoryId, organizationId, requestId);
  if (await existing(teamId)) return "existing";

  try {
    validateIssue(await provider.create({ id, teamId, title, description }), teamId);
    return "created";
  } catch {
    await validateScope(repositoryId, teamId);
    if (await existing(teamId)) return "reconciled";
    throw new Error("Linear QA creation could not be confirmed.");
  }

  async function validateScope(repositoryId: number, teamId: string) {
    privateRepository(await provider.repository(), repositoryId);
    const scope = record(await provider.scope(teamId));
    requireQa(record(scope.organization).id === organizationId);
    privateTeam(scope.team, teamId);
  }

  function validateIssue(value: unknown, teamId: string) {
    const issue = record(value);
    requireQa(issue.id === id);
    privateTeam(issue.team, teamId);
  }

  async function existing(teamId: string) {
    const issue = await provider.lookup(id);
    if (issue === undefined) return false;
    validateIssue(issue, teamId);
    return true;
  }
}
