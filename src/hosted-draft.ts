import { policy } from "./automation/policy.ts";
import { digest, riskyText, unsafeChar } from "./core.ts";
import { draft } from "./drafts/index.ts";
import { verifyCodeOwner } from "./github/codeowners.ts";
import { object, requireValue as ok, positiveId, Rest, sameName } from "./github/rest.ts";
import type { Engine } from "./review.ts";

type Request = {
  repo: string;
  repoId: number;
  ref: string;
  actor: string;
  triggeringActor: string;
  issue: number;
  approval?: string;
  policy: unknown;
  readToken: string;
  gitWriteToken?: string;
  request?: typeof fetch;
  token: () => Promise<string>;
  prepareImage: (image: string) => Promise<void>;
  engine: Engine;
  publish?: typeof draft;
};

export async function hostedDraft(input: Request) {
  const config = policy(input.policy);
  const { repo, repoId, actor, triggeringActor, request = fetch } = input;
  ok(
    config.enabled &&
      config.mode === "approval" &&
      config.repo === repo &&
      config.repoId === repoId &&
      positiveId(input.issue) &&
      actor.toLowerCase() === triggeringActor.toLowerCase() &&
      /^[a-z\d-]+$/i.test(actor),
  );
  const rest = new Rest(input.readToken, request);
  const get = async (path: string) => object((await rest.json(`/repos/${repo}${path}`)).data);
  const verifyActor = async () => {
    const access = await get(`/collaborators/${actor}/permission`);
    const user = object(access.user);
    ok(
      sameName(user.login, actor) &&
        user.type === "User" &&
        positiveId(user.id) &&
        config.owners.includes(user.id) &&
        ["admin", "write"].includes(String(access.permission)),
    );
  };
  const live = async () => {
    await verifyActor();
    const repository = await get("");
    const branch = repository.default_branch;
    ok(
      repository.id === repoId &&
        sameName(repository.full_name, repo) &&
        typeof branch === "string" &&
        branch !== "." &&
        branch !== ".." &&
        input.ref === `refs/heads/${branch}`,
    );
    const base = (await get(`/commits/${encodeURIComponent(branch)}`)).sha;
    ok(typeof base === "string" && /^[a-f0-9]{40}$/.test(base));
    if (config.codeOwners)
      verifyCodeOwner(await get(`/contents/.github/CODEOWNERS?ref=${base}`), config.paths, actor);
    const issue = await get(`/issues/${input.issue}`);
    ok(
      issue.number === input.issue &&
        positiveId(issue.id) &&
        issue.state === "open" &&
        !issue.pull_request &&
        typeof issue.title === "string" &&
        (typeof issue.body === "string" || issue.body === null),
    );
    const goal = [issue.title, issue.body].filter(Boolean).join("\n");
    ok(
      goal.trim() &&
        goal.length <= 3900 &&
        !riskyText.test(goal) &&
        !unsafeChar.test(goal.replace(/[\r\n\t]/g, "")) &&
        !/\b(?:zero.day|credentials? leak|security vulnerability|private key|exploit disclosure)\b/i.test(
          goal,
        ),
    );
    const approval = digest([
      "hexybot-hosted-draft-v1",
      config.tenant,
      config.revision,
      repo,
      issue.id,
      input.issue,
      base,
      goal,
    ]);
    return { base, goal, approval };
  };
  const approved = await live();
  const preview = {
    approval: approved.approval,
    base: approved.base,
    issue: input.issue,
    paths: config.paths,
    provider: config.routes.draft.provider,
    model: config.routes.draft.model,
  };
  if (!input.approval) return { ...preview, url: undefined };
  ok(input.approval === approved.approval);
  const authorize = async () => {
    ok((await live()).approval === approved.approval);
  };
  await input.prepareImage(config.image);
  await authorize();
  const result = await (input.publish ?? draft)({
    repo,
    base: approved.base,
    taskId: approved.approval.slice(0, 32),
    goal: approved.goal,
    paths: config.paths,
    image: config.image,
    check: config.check,
    token: await input.token(),
    gitWriteToken: input.gitWriteToken,
    signal: AbortSignal.timeout(8 * 60_000),
    authorize,
    request,
    engine: input.engine,
  });
  return { ...preview, ...result };
}
