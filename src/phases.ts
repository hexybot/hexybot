import { appName, appSlug } from "./app-identity.ts";
import { summaryMarkdown } from "./change-summary.ts";
import { feedback, inspectPatch, reviewScope, validateScope } from "./compliance/index.ts";
import { type CallerHint, digest, type RawFile, type Snapshot, snapshot } from "./core.ts";
import { collect, summarize } from "./council.ts";
import { allowed, specialize } from "./decision.ts";
import {
  type ContextGap,
  contextGaps,
  type Finding,
  type InlineComment,
  renderComment,
  validateFindings,
} from "./findings.ts";
import { object } from "./github/rest.ts";
import { reviewBudget } from "./github/review-body.ts";
import type { Authorization, Context, GitHub } from "./github.ts";
import {
  type Plan as KnowledgePlan,
  lookupKeys,
  research,
  selectKnowledge,
  validateUsage,
} from "./knowledge/index.ts";
import type { Personality } from "./personality.ts";
import { type Adaptive, choose } from "./planner.ts";
import { githubAlert } from "./presentation.ts";
import type { Profile } from "./profiles.ts";
import { analyze } from "./quality/index.ts";
import {
  type Engine,
  extendedHostedReview,
  OutputLimitError,
  ReviewFailure,
  type Route,
  review,
} from "./review.ts";
import { reviewBatchBytes, reviewBatches } from "./review-batches.ts";
import { ReviewBlocked } from "./review-errors.ts";
import { teamEngine } from "./teams.ts";
import { TransientRequestError } from "./transient.ts";
import { reconcile, verifyCandidates } from "./verification.ts";

type Client = Pick<GitHub, "authorize" | "files" | "publish"> &
  Partial<
    Pick<
      GitHub,
      "compareReviewWorkflow" | "nodeMajor" | "threadHistory" | "compliance" | "reviewFeedback"
    >
  >;
function newerNodeTypes(input: Snapshot) {
  const manifest = input.files.find((f) => f.path === "package.json");
  if (!manifest) return;
  const additions = manifest.patch.split("\n").filter((row) => row.startsWith("+"));
  for (const [index, row] of additions.entries()) {
    const raw = /^\+\s*"@types\/node"\s*:\s*"[~^]?(\d{1,3})\.\d+\.\d+"/.exec(row)?.[1];
    const line = manifest.lines[index];
    if (raw && line) return { major: Number(raw), line };
  }
}
function compatibility(input: Snapshot, node: unknown): Finding | undefined {
  const update = newerNodeTypes(input);
  if (
    !update ||
    typeof node !== "number" ||
    !Number.isInteger(node) ||
    node < 1 ||
    update.major <= node
  )
    return;
  return {
    path: "package.json",
    line: update.line,
    severity: "high",
    title: "Node typings exceed the pinned runtime",
    evidence: `The base pins Node ${node}. The proposed Node ${update.major} typings can allow APIs unavailable in that runtime.`,
    suggestion: `Keep @types/node on major ${node} until the runtime migration is verified.`,
  };
}
type Action = {
  motion?: boolean;
  knowledge?: KnowledgePlan;
  hostedRecovery?: boolean;
  compliance?: boolean;
  verify?: boolean;
  style?: Personality;
  id: string;
  ctx: Context;
  config: Route;
  router?: Adaptive;
  members?: Profile[];
  advisor?: boolean;
  team?: string;
} & (
  | {
      step: "prepare";
      lookupKeys?: (keys: string[]) => void;
      api: Client;
      context?: (
        auth: Authorization,
        raw: RawFile[],
        input: Snapshot,
      ) => Promise<CallerHint[] | undefined>;
    }
  | {
      step: "reason";
      packet: string;
      reviewerFailed?: (error: unknown) => void;
      credentials?: NodeJS.ProcessEnv;
      liveScope?: () => Promise<unknown>;
      request?: typeof fetch;
      engine: Engine;
      available?: (member: Profile) => boolean;
      worker?: (member: Profile) => Engine;
    }
  | { step: "publish"; report: string; api: Client; failure?: boolean }
);

function encode(value: unknown) {
  let data = Buffer.from(JSON.stringify(value)).toString("base64");
  if (data.length > 96000 && value && typeof value === "object" && "changes" in value) {
    const { changes: _optional, ...required } = value;
    data = Buffer.from(JSON.stringify(required)).toString("base64");
  }
  if (data.length > 96000) throw new Error("Action output too large.");
  return data;
}

function decode(value: string) {
  if (!value || value.length > 96000) throw new Error("Invalid action input.");
  return JSON.parse(Buffer.from(value, "base64").toString("utf8"));
}

export function preparedReview(value: string): Authorization | undefined {
  const { auth, files } = decode(value);
  return Array.isArray(files) && files.length ? auth : undefined;
}

const maxFeedbackBytes = 8 * 1024;

export async function phase(task: Action): Promise<string> {
  try {
    return await execute(task);
  } catch (error) {
    if (task.step !== "reason" || !task.hostedRecovery || !(error instanceof ReviewBlocked))
      throw error;
    task.reviewerFailed?.(error);
    return encode({ hash: decode(task.packet).hash, blocked: error.kind });
  }
}

async function execute(task: Action): Promise<string> {
  const { ctx, id, config, style } = task;
  if (task.verify && task.router) throw new Error("Verification requires a fixed route.");
  const run = digest({
    verify: task.verify,
    hostedRecovery: task.hostedRecovery,
    repo: ctx.repo,
    id,
    actor: ctx.actor,
    style,
    config,
    members: task.members,
    advisor: task.advisor,
    team: task.team,
    router: task.router,
    knowledge: task.knowledge,
    compliance: task.compliance,
    inlineBotId: ctx.inlineBotId,
  });
  if (task.step === "reason") {
    const {
      job,
      auth,
      files,
      hash,
      node,
      callers,
      contextHash,
      policyHash,
      coverage,
      compliance,
      feedback,
      feedbackHash,
    } = decode(task.packet);
    if (job !== run || !Array.isArray(files)) throw new Error("Stale input.");
    const input = snapshot(files, ctx.handle ? "default" : "review");
    if (!task.compliance && (compliance !== undefined || policyHash !== undefined))
      throw Error("Unexpected policy.");
    if (compliance !== undefined) input.compliance = validateScope(compliance, input);
    if (
      hash !== digest({ run, auth, files: input.files, node, policyHash, compliance, coverage }) ||
      input.skipped.length
    )
      throw new Error("Invalid input.");
    if (callers !== undefined) {
      if (
        !Array.isArray(callers) ||
        callers.length > 8 ||
        Buffer.byteLength(JSON.stringify(callers)) > 2048 ||
        digest({ hash, callers }) !== contextHash
      )
        throw new Error("Invalid caller hints.");
      input.callers = callers;
    }
    if (feedback !== undefined) {
      if (
        !Array.isArray(feedback) ||
        feedback.length > 8 ||
        Buffer.byteLength(JSON.stringify(feedback)) > maxFeedbackBytes ||
        digest({ hash, feedback }) !== feedbackHash
      )
        throw new Error("Invalid review feedback.");
      input.feedback = feedback;
    }
    const incompatible = ctx.handle ? compatibility(input, node) : undefined;
    if (incompatible) return encode({ hash, findings: [incompatible] });
    if (task.router && !input.files.length) return encode({ hash, findings: [] });
    if (input.files.length && task.knowledge) {
      const selected = selectKnowledge(task.knowledge, input.files);
      if (selected.entries.length) {
        const repo = object(await task.liveScope?.());
        if (
          repo.id !== selected.scope.repoId ||
          object(repo.owner).id !== selected.scope.ownerId ||
          repo.private !== selected.scope.private
        )
          throw Error("Repository scope changed.");
      }
      input.knowledge = await research(
        selected,
        task.credentials ?? {},
        task.request,
        undefined,
        input,
        !task.router && !task.members,
      );
    }
    const usage = input.knowledge?.usage;
    const gaps = new Set<ContextGap>();
    const changes: string[] = [];
    const reportGaps = (values: ContextGap[], summary?: string) => {
      if (summary) changes.push(summary);
      for (const gap of values) gaps.add(gap);
    };
    async function checked(groups: Finding[][], getEngine: () => Engine, unavailable = false) {
      if (!task.verify) return {};
      if (unavailable)
        return {
          decisions: groups.flat().map((_, id) => ({ id, verdict: "insufficient", refs: [] })),
        };
      return {
        decisions: groups.some((group) => group.length)
          ? await verifyCandidates(input, groups, getEngine())
          : [],
      };
    }
    if (!task.members && !task.router) {
      const findings = input.files.length
        ? await review(input, task.engine, style, undefined, reportGaps)
        : [];
      return encode({
        hash,
        usage,
        changes,
        gaps: [...gaps].sort(),
        findings,
        ...(await checked([findings], () => task.engine)),
      });
    }
    const { worker: baseWorker, available } = task;
    if (!baseWorker) throw new Error("Missing worker.");
    const worker = (p: Profile) => specialize(p.card, baseWorker(p));
    const routeInput = { task: "review", files: input.files, callers: input.callers };
    const availablePlans = allowed(task.router?.plans ?? [], routeInput).filter(
      (p) => !available || p.members.every(available),
    );
    const callBudget = task.router?.maxCalls ?? 0;
    const batchProfile =
      task.hostedRecovery &&
      !task.knowledge &&
      !input.compliance &&
      input.bytes > reviewBatchBytes &&
      callBudget >= 2
        ? availablePlans.find((p) => p.name === task.router?.recovery && p.mode === "solo")
        : undefined;
    const batchWorker = batchProfile?.members[0];
    if (batchWorker) {
      const result = await reviewBatches(
        input,
        worker(batchWorker),
        callBudget,
        style,
        task.reviewerFailed,
        batchWorker,
      );
      return encode({ hash, scenario: batchProfile?.name, ...result });
    }
    const selected = task.router
      ? await choose(
          {
            planner: task.router.planner,
            recovery: task.router.recovery,
            jev: task.router.jev,
            plans: availablePlans,
          },
          task.router.mode,
          routeInput,
          baseWorker,
        )
      : undefined;
    const members = selected?.members ?? task.members;
    const first = members?.[0];
    if (!members || !first) throw new Error("Empty route.");
    const scenario = selected?.name;
    const kind = selected?.mode ?? (task.team ? "team" : "council");
    if (kind === "council") {
      const failed: number[] = [];
      let leadBlocked = false;
      const votes = await collect(
        input,
        members,
        worker,
        style,
        task.advisor,
        reportGaps,
        task.hostedRecovery
          ? (index, error) => {
              if (error instanceof ReviewBlocked) {
                gaps.add(error.kind);
                if (index === 0) leadBlocked = true;
              }
              failed.push(index);
              task.reviewerFailed?.(error);
            }
          : undefined,
      );
      return encode({
        hash,
        usage,
        changes,
        gaps: [...gaps].sort(),
        scenario,
        votes,
        ...(failed.length ? { failed: failed.sort((a, b) => a - b) } : {}),
        ...(await checked(
          votes.map((vote) => vote ?? []),
          () => worker(first),
          leadBlocked,
        )),
      });
    }
    let activeScenario = scenario;
    let findings: Finding[] = [];
    if (input.files.length) {
      try {
        findings = await review(
          input,
          kind === "team" ? teamEngine(members, worker) : worker(first),
          style,
          undefined,
          reportGaps,
          10,
          task.hostedRecovery && kind === "solo" && extendedHostedReview(first) ? 130_000 : 90_000,
        );
      } catch (error) {
        const backup = availablePlans.find(
          (p) => p.name === task.router?.recovery && p.mode === "solo",
        )?.members[0];
        const sameRoute = task.router?.recovery === scenario;
        const compact =
          error instanceof OutputLimitError ||
          (error instanceof Error && error.name === "TimeoutError");
        const reservedCalls = 2 + Number(!!task.router?.planner) + Number(!!task.router?.jev);
        if (
          error instanceof ReviewBlocked ||
          !task.hostedRecovery ||
          kind !== "solo" ||
          !backup ||
          (sameRoute && !compact) ||
          reservedCalls > (task.router?.maxCalls ?? 0) ||
          !(error instanceof ReviewFailure || error instanceof TransientRequestError || compact)
        )
          throw error;
        task.reviewerFailed?.(error);
        gaps.clear();
        findings = await review(
          input,
          worker(backup),
          style,
          compact
            ? "Report only the highest-impact regressions. Keep evidence and suggestions concise."
            : undefined,
          reportGaps,
          compact ? 2 : 10,
        );
        activeScenario = task.router?.recovery;
      }
    }
    return encode({
      hash,
      usage,
      changes,
      gaps: [...gaps].sort(),
      scenario: activeScenario,
      findings,
      ...(await checked([findings], () => worker(first))),
    });
  }
  const auth = await task.api.authorize(ctx);
  const raw = await task.api.files(ctx, auth);
  const input = snapshot(raw, ctx.handle ? "default" : "review");
  const node =
    ctx.handle && newerNodeTypes(input) ? await task.api.nodeMajor?.(ctx, auth) : undefined;
  if (task.compliance && !task.api.compliance) throw Error("Missing compliance reader.");
  const settings = task.compliance ? await task.api.compliance?.(ctx, auth) : undefined;
  const policy = settings?.review.pullRequests ? settings : undefined;
  const policyHash = policy ? digest(policy) : undefined;
  const coverage = digest({ skipped: input.skipped, since: ctx.since });
  const compliance = policy ? reviewScope(policy, input) : undefined;
  const hash = digest({ run, auth, files: input.files, node, policyHash, compliance, coverage });
  if (task.step === "prepare") {
    const runtimeOnly = ctx.handle && compatibility(input, node);
    if (task.knowledge && !runtimeOnly)
      task.lookupKeys?.(lookupKeys(selectKnowledge(task.knowledge, input.files)));
    const packet: {
      job: string;
      auth: Authorization;
      files: Snapshot["files"];
      hash: string;
      node?: number;
      policyHash?: string;
      coverage: string;
      compliance?: Snapshot["compliance"];
      callers?: CallerHint[];
      contextHash?: string;
    } = { job: run, auth, files: input.files, hash, node, policyHash, compliance, coverage };
    if (!input.files.length || runtimeOnly) return encode(packet);
    const [hints, prior] = await Promise.allSettled([
      Promise.resolve().then(() => task.context?.(auth, raw, input)),
      Promise.resolve().then(() => task.api.reviewFeedback?.(ctx, auth, input)),
    ]);
    let encoded = encode(packet);
    if (hints.status === "fulfilled" && hints.value?.length) {
      const callers = hints.value;
      const contextHash = digest({ hash, callers });
      try {
        encoded = encode({ ...packet, callers, contextHash });
        Object.assign(packet, { callers, contextHash });
      } catch {
        /* Omit optional context if it exceeds the packet limit. */
      }
    }
    const feedback = prior.status === "fulfilled" ? (prior.value?.slice(0, 8) ?? []) : [];
    while (feedback.length) {
      if (Buffer.byteLength(JSON.stringify(feedback)) <= maxFeedbackBytes) {
        try {
          return encode({ ...packet, feedback, feedbackHash: digest({ hash, feedback }) });
        } catch {
          /* Try fewer excerpts if the complete packet exceeds its limit. */
        }
      }
      feedback.pop();
    }
    return encoded;
  }

  // Reconstruct the line map from GitHub. Validate model-supplied text again before publication.
  const report = decode(task.report);
  if (hash !== report.hash) throw new Error("Stale review.");
  if (task.failure) {
    if (report.job !== run) throw new Error("Stale review request.");
    await task.api.publish(
      { ...ctx, reviewFailure: true },
      auth,
      githubAlert(
        "CAUTION",
        `**Review failed** · ${appName} could not finish reviewing commit \`${auth.head.slice(0, 12)}\`. See the \`reason\` job in [this workflow run](https://github.com/${ctx.repo}/actions/runs/${id}) for details. A maintainer can request a fresh review with \`/${appSlug} review\`.`,
      ),
      undefined,
      false,
    );
    return "published";
  }
  const workflowComparison = input.skipped.some(
    (item) => item.path === ".github/workflows/hexybot.yml" && item.reason === "protected path",
  )
    ? await task.api.compareReviewWorkflow?.(ctx, auth)
    : undefined;
  let checks = policy ? feedback(inspectPatch(policy, input)) : "";
  const blocked = report.blocked;
  if (blocked !== undefined) {
    if (
      !task.hostedRecovery ||
      !["refused", "permission", "unclassified"].includes(blocked) ||
      !input.files.length
    )
      throw Error("Invalid handoff.");
    const reason =
      blocked === "permission"
        ? "Provider access denied. Check the configured permissions."
        : blocked === "refused"
          ? "A provider declined the request."
          : "Unrecognized provider response. Check the task and configuration.";
    const body = githubAlert(
      "WARNING",
      `**Review incomplete** · ${reason} Human review required for commit \`${auth.head.slice(0, 12)}\`. Inspect the full diff. After resolving the cause, a maintainer can start a fresh review with \`/${appSlug} review\`.`,
    );
    await task.api.publish(
      ctx,
      auth,
      [body, await localChecks(input), checks].filter(Boolean).join("\n\n"),
      undefined,
      false,
    );
    return "published";
  }
  const inline: InlineComment[] | undefined = ctx.inlineBotId ? [] : undefined;
  const history = inline && ctx.automatic ? await task.api.threadHistory?.(ctx, auth) : undefined;
  const expected = ctx.handle ? compatibility(input, node) : undefined;
  const plan =
    task.knowledge && !expected && input.files.length
      ? selectKnowledge(task.knowledge, input.files)
      : undefined;
  const usage = validateUsage(report.usage, plan);
  if (usage.length) input.knowledge = { usage, evidence: [] };
  const routed = task.router && !expected && input.files.length;
  const selected = routed
    ? allowed(task.router?.plans ?? [], {
        task: "review",
        files: input.files,
        callers: input.callers,
      }).find((p) => p.name === report.scenario)
    : undefined;
  if (routed ? !selected : report.scenario !== undefined) throw new Error("Invalid review route.");
  const members = selected?.members ?? task.members;
  function verified(groups: Finding[][]) {
    if (task.verify && !expected) return reconcile(input, groups, report.decisions);
    if (report.decisions !== undefined) throw new Error("Unexpected verification.");
    return { kept: groups, summary: "", insufficient: 0 };
  }
  const gaps = contextGaps(report.gaps);
  if (
    gaps.some((g) => ["refused", "permission", "unclassified", "missing-batch"].includes(g)) ||
    report.failed?.length
  )
    checks = [checks, await localChecks(input)].filter(Boolean).join("\n\n");
  if (expected && gaps.length) throw new Error("Unexpected review context gaps.");
  const complete = (insufficient: number) =>
    !expected && !insufficient && !gaps.length && input.files.length > 0 && !input.skipped.length;
  const github = {
    repo: ctx.repo,
    pull: auth.number,
    head: auth.head,
    maxBytes: reviewBudget(ctx, auth),
  };
  const changeSummary =
    !expected && input.files.length ? summaryMarkdown(report.changes) : undefined;
  const motion = task.motion !== false && !ctx.since && !checks;
  const attribution = selected ? `${task.router?.mode} → ${selected.name}` : "";
  if (members && !expected && (selected ? selected.mode === "council" : !task.team)) {
    if (!Array.isArray(report.votes) || report.votes.length !== members.length)
      throw new Error("Invalid votes.");
    const failed: unknown = report.failed ?? [];
    if (
      !Array.isArray(failed) ||
      new Set(failed).size !== failed.length ||
      failed.length >= members.length ||
      (failed.length && !task.hostedRecovery) ||
      !failed.every(
        (i) => Number.isInteger(i) && i >= 0 && i < members.length && report.votes[i] === null,
      )
    )
      throw new Error("Invalid failed reviewers.");
    const votes = report.votes.map((findings: unknown, index: number) => {
      if (
        findings === null &&
        (failed.includes(index) || (task.advisor && members.length === 3 && index === 2))
      )
        return null;
      return validateFindings({ findings }, input);
    });
    if (votes.every((vote: Finding[] | null) => vote === null)) throw new Error("No review votes.");
    const { kept, summary, insufficient } = verified(
      votes.map((vote: Finding[] | null) => vote ?? []),
    );
    const body = summarize(
      input,
      members,
      kept.map((vote, index) => (votes[index] === null ? null : vote)),
      inline,
      history,
      {
        style,
        insufficient,
        motion,
        changeSummary,
        workflowComparison,
        failedReviewers: failed.length,
        gaps,
        github,
        footer: checks,
        trace: [attribution, summary].filter(Boolean).join("\n\n"),
      },
    );
    await task.api.publish(
      ctx,
      auth,
      body,
      inline,
      !failed.length && complete(insufficient),
      changeSummary ? report.changes : undefined,
    );
    return "published";
  }
  const findings = validateFindings({ findings: report.findings }, input);
  if (expected && digest(findings) !== digest([expected]))
    throw new Error("Invalid runtime compatibility report.");
  const { kept, summary, insufficient } = verified([findings]);
  const team = selected?.mode === "team" ? selected.name : task.team;
  const lead = selected?.members[0] ?? config;
  const by = expected
    ? "Runtime compatibility check"
    : team
      ? `Team ${team} · ${members?.map((m) => `${m.profile} (${m.provider}/${m.model})`).join(" · ")}`
      : `${lead.provider} · \`${lead.model}\``;
  const body = renderComment(input, kept[0] ?? [], undefined, inline, history, {
    style,
    github,
    workflowComparison,
    motion,
    changeSummary,
    runtimeOnly: !!expected,
    insufficient,
    gaps,
    footer: checks,
    reviewer: {
      label: "Review details",
      lines: [[by, attribution].filter(Boolean).join(" · "), ...(summary ? [summary] : [])],
    },
  });
  await task.api.publish(
    ctx,
    auth,
    body,
    inline,
    complete(insufficient),
    changeSummary ? report.changes : undefined,
  );
  return "published";
}

async function localChecks(input: Snapshot) {
  const { findings, coverage } = await analyze(input.files);
  const counts = new Map<string, number>();
  for (const { rule } of findings) if (rule) counts.set(rule, (counts.get(rule) ?? 0) + 1);
  const summary = [...counts].map(([id, n]) => `${id} × ${n}`).join(", ");
  if (!summary && !coverage.diagnosticsOmitted) return "";
  return `Offline checks on selected JS/TS additions · ${summary || "No rule matches"}${coverage.diagnosticsOmitted ? " (additional matches omitted)" : ""}. These checks cannot establish complete coverage.`;
}
