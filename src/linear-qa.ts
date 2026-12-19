import { createHash } from "node:crypto";
import { record } from "./connectors/http.ts";
import { positiveId } from "./github/rest.ts";

type IssueInput = { id: string; teamId: string; title: string; description: string };

export type QaProvider = {
  repository(): Promise<unknown>;
  scope(teamId: string): Promise<unknown>;
  lookup(issueId: string): Promise<unknown>;
  create(input: IssueInput): Promise<unknown>;
  evidence?(reference: DesignMedia): Promise<Buffer[]>;
};

const approvedImages = {
  "before.png": "Baseline screenshot",
  "after.png": "Head screenshot",
  "diff.png": "Visual difference",
};

type ImageName = keyof typeof approvedImages;
type DesignMedia = {
  run: number;
  artifact: number;
  pull: number;
  attempt: number;
  files: ImageName[];
  base: string;
  head: string;
  scenario?: string;
};

const sha = (value: unknown): value is string =>
  typeof value === "string" && /^[0-9a-f]{40}$/.test(value);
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

export function approvedQaRequest(eventValue: unknown, policyValue: unknown) {
  const { repositoryId, staffIds, organizationId, teamId, designMedia } = record(policyValue);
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
  const hasMedia = Object.hasOwn(payload, "evidence");
  requireQa(Object.keys(payload).length === (hasMedia ? 4 : 3));
  const media = hasMedia ? approvedMedia(payload.evidence, designMedia) : undefined;
  const requestId = payload.request_id;
  requireQa(typeof requestId === "string" && /^[a-z0-9][a-z0-9_-]{0,63}$/.test(requestId));
  const title = requestText(payload.title, 200);
  requireQa(!/[\r\n\t]/u.test(title));
  const description = requestText(payload.description, 8192);
  return { repositoryId, organizationId, teamId, requestId, title, description, media };
}

function approvedMedia(value: unknown, enabled: unknown): DesignMedia {
  requireQa(enabled === true);
  const {
    run_id: run,
    artifact_id: artifact,
    pull,
    attempt,
    base,
    head,
    scenario,
    files,
  } = record(value);
  requireQa(
    positiveId(run) &&
      positiveId(artifact) &&
      positiveId(pull) &&
      positiveId(attempt) &&
      sha(base) &&
      sha(head) &&
      (scenario === undefined ||
        (typeof scenario === "string" && /^[a-z0-9][a-z0-9-]{0,39}$/.test(scenario))) &&
      Array.isArray(files) &&
      files.length > 0 &&
      files.length <= 3 &&
      new Set(files).size === files.length &&
      files.every((file) => typeof file === "string" && Object.hasOwn(approvedImages, file)),
  );
  return { run, artifact, pull, attempt, base, head, ...(scenario && { scenario }), files };
}

export function verifyDesignMediaArtifact(
  approved: { repositoryId: number; media?: DesignMedia },
  repository: string,
  values: { repo: unknown; artifact: unknown; run: unknown },
) {
  const ref = approved.media;
  requireQa(ref);
  const repo = record(values.repo);
  privateRepository(repo, approved.repositoryId);
  requireQa(
    repo.full_name === repository &&
      repo.archived === false &&
      typeof repo.default_branch === "string",
  );
  const artifact = record(values.artifact);
  const run = record(values.run);
  const source = record(artifact.workflow_run);
  const workflow = ".github/workflows/design-review.yml";
  const paths = [
    workflow,
    `${workflow}@${repo.default_branch}`,
    `${workflow}@refs/heads/${repo.default_branch}`,
  ];
  if (sha(run.head_sha)) paths.push(`${workflow}@${run.head_sha}`);
  requireQa(
    artifact.id === ref.artifact &&
      artifact.expired === false &&
      artifact.name === `hexybot-design-${ref.pull}-${ref.attempt}` &&
      positiveId(artifact.size_in_bytes) &&
      artifact.size_in_bytes <= 32 * 1024 * 1024 &&
      source.id === ref.run &&
      source.repository_id === approved.repositoryId &&
      run.id === ref.run &&
      record(run.repository).id === approved.repositoryId &&
      record(run.head_repository).id === approved.repositoryId &&
      run.head_branch === repo.default_branch &&
      typeof run.path === "string" &&
      paths.includes(run.path) &&
      run.event === "workflow_dispatch" &&
      run.conclusion === "success",
  );
  return ref;
}

export function verifyDesignMediaReport(ref: DesignMedia, input: unknown) {
  const report = record(input);
  const source = record(report.source);
  requireQa(
    report.version === 1 &&
      source.run === ref.run &&
      source.attempt === ref.attempt &&
      (source.pull === undefined || source.pull === ref.pull) &&
      source.base === ref.base &&
      source.head === ref.head &&
      (source.scenario ?? "") === (ref.scenario ?? ""),
  );
}

export async function linearQa(
  eventValue: unknown,
  policyValue: unknown,
  provider: QaProvider,
  prepare?: (reference: DesignMedia) => Promise<void>,
) {
  const { repositoryId, organizationId, teamId, requestId, title, description, media } =
    approvedQaRequest(eventValue, policyValue);
  await validateScope(repositoryId, teamId);
  const id = issueId(repositoryId, organizationId, requestId);
  if (await existing(teamId)) return "existing";
  if (prepare) {
    if (media) await prepare(media);
    return "ready";
  }

  let content = description;
  if (media) {
    requireQa(provider.evidence);
    const images = await provider.evidence(media);
    requireQa(images.length === media.files.length);
    const pngStart = Buffer.from("89504e470d0a1a0a0000000d49484452", "hex");
    const pngEnd = Buffer.from("0000000049454e44ae426082", "hex");
    let size = 0;
    const embeds = images.map((image, index) => {
      const file = media.files[index];
      requireQa(
        file &&
          Buffer.isBuffer(image) &&
          image.subarray(0, 16).equals(pngStart) &&
          image.subarray(-12).equals(pngEnd),
      );
      size += image.length;
      requireQa(size <= 256 * 1024);
      return `![${approvedImages[file]}](data:image/png;base64,${image.toString("base64")})`;
    });
    content += `\n\n### Approved design evidence\n\n${embeds.join("\n\n")}`;
    await validateScope(repositoryId, teamId);
  }

  try {
    validateIssue(await provider.create({ id, teamId, title, description: content }), teamId);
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
