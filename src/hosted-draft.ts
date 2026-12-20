import { appSlug } from "./app-identity.ts";
import { policy } from "./automation/policy.ts";
import { signedSpec } from "./automation/spec-handoff.ts";
import { guidance } from "./compliance/catalog.ts";
import { repositoryPolicy } from "./compliance/github.ts";
import type { draftSource } from "./connectors/source.ts";
import { digest, instructionOverride, riskyText, unsafeChar } from "./core.ts";
import { draft } from "./drafts/index.ts";
import type { Recovery } from "./drafts/recovery.ts";
import { safePath, secretPath } from "./drafts/tree.ts";
import { freshApprovalComment } from "./github/approval-comment.ts";
import { verifyCodeOwner } from "./github/codeowners.ts";
import { issueComments } from "./github/issue-comments.ts";
import { issueGuard, markWatch } from "./github/ownership.ts";
import { object, requireValue as ok, positiveId, Rest, sameName } from "./github/rest.ts";
import { interruptible } from "./github/work.ts";
import { confirmedBug, type Repair } from "./intake.ts";
import type { Engine } from "./review.ts";
import type { Plan } from "./teams.ts";

type Request = {
  appId?: number;
  operator?: { id: number; selectedFilesOnly: boolean };
  compliance?: boolean;
  repo: string;
  repoId: number;
  ref: string;
  actor: string;
  triggeringActor: string;
  issue: ReturnType<typeof draftSource>;
  approval?: string;
  qaEvidence?: string;
  quorum?: number;
  started?: (authorize: () => Promise<void>) => Promise<void>;
  decision?: { base: string; title: string; body: string | null; comment: number };
  gateway?: { base: string; comment: number; actor: string };
  repair?: { base: string; rule: Repair };
  policy: unknown;
  readToken: string;
  gitWriteToken?: string;
  request?: typeof fetch;
  token: () => Promise<string>;
  prepareImage: (image: string) => Promise<void>;
  team?: Plan;
  recovery?: (approval: string) => Recovery;
  engine: Engine;
  publish?: typeof draft;
  outcome?: Parameters<typeof draft>[0]["outcome"];
  progress?: Parameters<typeof draft>[0]["progress"];
};

export class QaEvidenceGoalLimit extends Error {
  constructor() {
    super(
      "Ticket and QA evidence exceed the hosted draft goal limit of 3,900 characters. Shorten the notes or ticket.",
    );
  }
}

export async function hostedDraft(input: Request) {
  const external = typeof input.issue === "object" ? input.issue : undefined;
  const label = typeof input.issue === "number" ? input.issue : input.issue.label;
  const config = policy(input.policy);
  ok(!config.knowledge?.drafts && !config.codeFix && !config.securityUpdate);
  const contextPaths = config.workflow?.documents.length
    ? [...new Set([...config.workflow.documents, ...(config.contextPaths ?? [])])]
    : config.contextPaths;
  const operator = input.operator;
  if (operator) ok(external && positiveId(operator.id) && config.owners.includes(operator.id));
  const buildPaths = operator?.selectedFilesOnly
    ? [...new Set([...config.paths, ...(contextPaths ?? [])])]
    : undefined;
  if (buildPaths) {
    ok(!config.createPaths && !config.deletePaths);
    for (const path of buildPaths) {
      safePath(path);
      ok(!secretPath(path));
    }
  }
  const gateway = input.gateway;
  ok(!config.deletePaths || (!input.repair && !input.decision));
  ok(
    !config.repairLadder &&
      !config.repairProfile &&
      !config.draftReviewers &&
      !config.draftWorkers &&
      !(input.team && (config.revisions || config.explore)),
  );
  if (input.team)
    ok(
      input.team.mode === "team" &&
        input.team.calls === input.team.members.length + 1 &&
        input.team.calls <= config.maxCalls,
    );
  const { repo, repoId, actor, triggeringActor, request = fetch } = input;
  ok(
    config.enabled &&
      config.mode === "approval" &&
      config.repo === repo &&
      config.repoId === repoId &&
      (external || positiveId(input.issue)) &&
      (gateway || actor.toLowerCase() === triggeringActor.toLowerCase()) &&
      (gateway ? /^[a-z\d-]+\[bot\]$/i.test(actor) : /^[a-z\d-]+$/i.test(actor)),
  );
  const quorum = input.quorum ?? 1;
  ok(positiveId(quorum) && quorum <= Math.min(5, new Set(config.owners).size));
  if (external) ok(!input.repair && !input.decision && quorum === 1);
  if (gateway)
    ok(
      actor === gateway.actor &&
        positiveId(gateway.comment) &&
        !external &&
        !input.repair &&
        !input.decision &&
        !input.approval &&
        input.qaEvidence === undefined,
    );
  if (quorum > 1) ok(!input.repair && !input.approval);
  const evidence = input.qaEvidence;
  if (evidence !== undefined)
    ok(
      typeof evidence === "string" &&
        evidence.trim().length > 0 &&
        Buffer.byteLength(evidence, "utf8") <= 1200 &&
        !input.repair &&
        !input.decision &&
        quorum === 1,
    );
  const rest = new Rest(input.readToken, request);
  const get = async (path: string) => object((await rest.json(`/repos/${repo}${path}`)).data);
  const verifyActor = async (login = actor, expected?: number) => {
    ok(/^[a-z\d-]+$/i.test(login));
    const access = await get(`/collaborators/${login}/permission`);
    const user = object(access.user);
    ok(
      sameName(user.login, login) &&
        (expected === undefined || user.id === expected) &&
        user.type === "User" &&
        positiveId(user.id) &&
        config.owners.includes(user.id) &&
        ["admin", "write"].includes(String(access.permission)),
    );
  };
  const readIssue = async () => {
    if (external) return external.read();
    const issue = await get(`/issues/${input.issue}`);
    ok(
      issue.number === input.issue &&
        positiveId(issue.id) &&
        issue.state === "open" &&
        !issue.pull_request &&
        typeof issue.title === "string" &&
        (typeof issue.body === "string" || issue.body === null),
    );
    return { id: issue.id, title: issue.title, body: issue.body, raw: issue };
  };
  const live = async () => {
    let approver = actor;
    let gatewayCommand: unknown;
    if (gateway) {
      const comment = await get(`/issues/comments/${gateway.comment}`);
      const user = object(comment.user);
      ok(
        comment.id === gateway.comment &&
          comment.issue_url === `https://api.github.com/repos/${repo}/issues/${input.issue}` &&
          freshApprovalComment(comment.created_at) &&
          comment.created_at === comment.updated_at &&
          user.type === "User" &&
          typeof user.login === "string" &&
          positiveId(user.id),
      );
      approver = user.login;
      gatewayCommand = comment.body;
      await verifyActor(approver, user.id);
      if (triggeringActor !== actor) await verifyActor(triggeringActor);
    } else if (!input.repair) await verifyActor(actor, operator?.id);
    const repository = await get("");
    if (external || evidence)
      ok(repository.private === true && repository.visibility === "private");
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
    ok(typeof base === "string" && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(base));
    if (config.codeOwners)
      verifyCodeOwner(
        await get(`/contents/.github/CODEOWNERS?ref=${base}`),
        config.paths,
        approver,
      );
    const issue = await readIssue();
    let command: unknown;
    if (input.decision) {
      const d = input.decision;
      ok(
        !input.repair &&
          base === d.base &&
          issue.title === d.title &&
          issue.body === d.body &&
          positiveId(d.comment),
      );
      const comment = await get(`/issues/comments/${d.comment}`);
      const user = object(comment.user);
      command = comment.body;
      ok(
        comment.id === d.comment &&
          (quorum > 1 || comment.body === `@${appSlug} approve`) &&
          comment.issue_url === `https://api.github.com/repos/${repo}/issues/${input.issue}` &&
          comment.created_at === comment.updated_at &&
          user.type === "User" &&
          sameName(user.login, actor) &&
          positiveId(user.id) &&
          config.owners.includes(user.id),
      );
    }
    const spec = "raw" in issue ? signedSpec(issue.raw, config.trustedSpecBots) : undefined;
    let goal = [
      issue.title,
      spec?.visibleBody ?? issue.body,
      evidence ? `Reviewed QA evidence\n${evidence}` : undefined,
    ]
      .filter(Boolean)
      .join("\n");
    const goalTooLong = goal.length > 3900;
    if (evidence && goalTooLong) throw new QaEvidenceGoalLimit();
    ok(
      goal.trim() &&
        !goalTooLong &&
        !riskyText.test(goal) &&
        !instructionOverride(goal) &&
        !unsafeChar.test(goal.replace(/[\r\n\t]/g, "")) &&
        !/\b(?:zero.day|credentials? leak|security vulnerability|private key|exploit disclosure)\b/i.test(
          goal,
        ),
    );
    if (input.repair) {
      ok(!spec);
      const { rule } = input.repair;
      ok(
        !config.codeOwners &&
          input.repair.base === base &&
          config.paths.length === 1 &&
          config.paths[0] === rule.path,
      );
      const file = await get(`/contents/${rule.path}?ref=${base}`);
      ok(file.type === "file" && typeof file.sha === "string");
      const trusted = confirmedBug({ title: issue.title, body: issue.body }, rule, file.sha);
      ok(trusted);
      goal = trusted;
    }
    const task = digest([
      quorum > 1
        ? ["quorum-v1", quorum]
        : input.decision
          ? "hexybot-comment-draft-v1"
          : "hexybot-hosted-draft-v1",
      ...(operator ? [["local-draft-v1", buildPaths ?? null]] : []),
      config.tenant,
      config.revision,
      ...(input.team ? [input.team] : []),
      repo,
      input.repair ? "repair" : issue.id,
      input.repair ? [input.repair.rule.blob, input.repair.rule.probe] : label,
      base,
      goal,
      ...(spec ? [spec.authorId, digest(issue.body)] : []),
      ...(evidence ? [["qa-evidence-v1", digest(evidence)]] : []),
    ]);
    const approval = operator ? digest(["local-operator-v2", operator.id, task]) : task;
    if (gateway) ok(base === gateway.base && gatewayCommand === `@${appSlug} approve ${approval}`);
    if (quorum > 1 && (input.decision || gateway)) {
      if (gateway) command = gatewayCommand;
      ok(command === `@${appSlug} approve ${approval}`);
      const comments = await issueComments(
        rest,
        `/repos/${repo}/issues/${input.issue}`,
        input.appId,
      );
      const votes = new Map<number, string>();
      for (const c of comments) {
        if (
          c.body !== command ||
          typeof c.created_at !== "string" ||
          c.created_at !== c.updated_at ||
          (gateway && !freshApprovalComment(c.created_at))
        )
          continue;
        const u = object(c.user);
        if (
          u.type === "User" &&
          positiveId(u.id) &&
          config.owners.includes(u.id) &&
          typeof u.login === "string"
        )
          votes.set(u.id, u.login);
      }
      if (votes.size < quorum)
        return {
          base,
          branch,
          raw: "raw" in issue ? issue.raw : undefined,
          goal,
          approval,
          task,
          waiting: true,
        };
      for (const [id, login] of [...votes].slice(0, quorum)) {
        await verifyActor(login, id);
        if (config.codeOwners)
          verifyCodeOwner(
            await get(`/contents/.github/CODEOWNERS?ref=${base}`),
            config.paths,
            login,
          );
      }
    }
    return {
      base,
      branch,
      raw: "raw" in issue ? issue.raw : undefined,
      goal,
      approval,
      task,
      waiting: false,
    };
  };
  const approved = await live();
  const taskId = approved.task.slice(0, 32);
  const preview = {
    ...(operator ? { recoveryBranch: `hexybot/draft-${taskId}` } : {}),
    approval: approved.approval,
    base: approved.base,
    issue: label,
    ...(evidence ? { qaEvidenceIncluded: true } : {}),
    paths: config.paths,
    ...(buildPaths ? { buildPaths } : {}),
    verifier: config.image,
    verificationSuites: 1 + (config.workflow?.checks?.length ?? 0),
    acceptanceCriteria: config.workflow?.criteria?.map(({ id }) => id) ?? [],
    ...(config.deletePaths ? { deletePaths: config.deletePaths } : {}),
    ...(config.createPaths?.length ? { createPaths: config.createPaths } : {}),
    ...(contextPaths ? { contextPaths } : {}),
    provider: input.team?.members[0]?.provider ?? config.routes.draft.provider,
    model: input.team?.members[0]?.model ?? config.routes.draft.model,
  };
  if (approved.waiting || (!input.approval && !input.decision && !input.repair && !gateway))
    return { ...preview, url: undefined };
  if (!input.decision && !input.repair && !gateway) ok(input.approval === approved.approval);
  const ownership = issueGuard(
    config,
    input.readToken,
    request,
    taskId,
    config.paths,
    config.owners,
  );
  const check = async (snapshot: typeof approved) => {
    const number = input.issue;
    if (typeof number === "number")
      await ownership.check(
        object(snapshot.raw),
        { head: snapshot.base, branch: snapshot.branch },
        () => markWatch(config, number, input.readToken, request),
      );
  };
  await check(approved);
  const recheck = async () => {
    const current = await live();
    ok(!current.waiting && current.approval === approved.approval);
    return current;
  };
  const authorize = async () => {
    await check(await recheck());
  };
  const recovery = input.recovery?.(approved.approval);
  await input.started?.(async () => {
    await recheck();
  });
  await input.prepareImage(config.image);
  await authorize();
  const settings = input.compliance ? await repositoryPolicy(get, approved.base) : undefined;
  const result = await (input.publish ?? draft)({
    outcome: input.outcome,
    progress: input.progress,
    repo,
    base: approved.base,
    style: config.personality,
    issueNumber: !input.repair && typeof input.issue === "number" ? input.issue : undefined,
    issueTitle:
      !input.repair &&
      typeof input.issue === "number" &&
      approved.raw &&
      typeof approved.raw.title === "string"
        ? approved.raw.title
        : undefined,
    taskId,
    recordCommit: ownership.receipt,
    goal: approved.goal,
    paths: config.paths,
    buildPaths,
    image: config.image,
    check: config.check,
    repairBaseline: config.repairBaseline,
    explore: config.explore,
    buildRepair: config.buildRepair,
    revisions: config.revisions,
    contextPaths,
    guidance: settings?.review.codeGeneration
      ? [...(config.workflow?.guidance ?? []), guidance(settings.frameworks)]
      : config.workflow?.guidance,
    additionalChecks: config.workflow?.checks,
    criteria: config.workflow?.criteria,
    createPaths: config.createPaths,
    deletePaths: config.deletePaths,
    regression: input.repair?.rule.probe,
    token: await input.token(),
    gitWriteToken: input.gitWriteToken,
    signal: AbortSignal.timeout(8 * 60_000),
    authorize,
    request,
    engine: interruptible(input.engine, authorize),
    checkpoint: recovery?.checkpoint,
  });
  return { ...preview, ...result };
}
