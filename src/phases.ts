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
import { details } from "./presentation.ts";
import type { Profile } from "./profiles.ts";
import { type Engine, type Route, review } from "./review.ts";
import { teamEngine } from "./teams.ts";
import { reconcile, verifyCandidates } from "./verification.ts";

type Client = Pick<GitHub, "authorize" | "files" | "publish"> &
  Partial<Pick<GitHub, "nodeMajor" | "threadHistory" | "compliance" | "reviewFeedback">>;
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
  knowledge?: KnowledgePlan;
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
      credentials?: NodeJS.ProcessEnv;
      liveScope?: () => Promise<unknown>;
      request?: typeof fetch;
      engine: Engine;
      available?: (member: Profile) => boolean;
      worker?: (member: Profile) => Engine;
    }
  | { step: "publish"; report: string; api: Client }
);

function encode(value: unknown) {
  const data = Buffer.from(JSON.stringify(value)).toString("base64");
  if (data.length > 96000) throw new Error("Action output too large.");
  return data;
}

function decode(value: string) {
  if (!value || value.length > 96000) throw new Error("Invalid action input.");
  return JSON.parse(Buffer.from(value, "base64").toString("utf8"));
}

const maxFeedbackBytes = 8 * 1024;

export async function phase(task: Action): Promise<string> {
  const { ctx, id, config, style } = task;
  if (task.verify && task.router) throw new Error("Verification requires a fixed route.");
  const run = digest({
    verify: task.verify,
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
    const input = snapshot(files);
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
      );
    }
    const usage = input.knowledge?.usage;
    const gaps = new Set<ContextGap>();
    const reportGaps = (values: ContextGap[]) => {
      for (const gap of values) gaps.add(gap);
    };
    async function checked(groups: Finding[][], getEngine: () => Engine) {
      if (!task.verify) return {};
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
        gaps: [...gaps].sort(),
        findings,
        ...(await checked([findings], () => task.engine)),
      });
    }
    const { worker: baseWorker, available } = task;
    if (!baseWorker) throw new Error("Missing worker.");
    const worker = (p: Profile) => specialize(p.card, baseWorker(p));
    const selected = task.router
      ? await choose(
          {
            planner: task.router.planner,
            recovery: task.router.recovery,
            jev: task.router.jev,
            plans: task.router.plans.filter((p) => !available || p.members.every(available)),
          },
          task.router.mode,
          { task: "review", files: input.files, callers: input.callers },
          baseWorker,
        )
      : undefined;
    const members = selected?.members ?? task.members;
    const first = members?.[0];
    if (!members || !first) throw new Error("Empty route.");
    const scenario = selected?.name;
    const kind = selected?.mode ?? (task.team ? "team" : "council");
    if (kind === "council") {
      const votes = await collect(input, members, worker, style, task.advisor, reportGaps);
      return encode({
        hash,
        usage,
        gaps: [...gaps].sort(),
        scenario,
        votes,
        ...(await checked(
          votes.map((vote) => vote ?? []),
          () => worker(first),
        )),
      });
    }
    const findings = input.files.length
      ? await review(
          input,
          kind === "team" ? teamEngine(members, worker) : worker(first),
          style,
          undefined,
          reportGaps,
        )
      : [];
    return encode({
      hash,
      usage,
      gaps: [...gaps].sort(),
      scenario,
      findings,
      ...(await checked([findings], () => worker(first))),
    });
  }
  const auth = await task.api.authorize(ctx);
  const raw = await task.api.files(ctx, auth);
  const input = snapshot(raw);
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

  // Reconstruct the line map from GitHub. Only the findings cross the model boundary.
  const report = decode(task.report);
  if (hash !== report.hash) throw new Error("Stale review.");
  const checks = policy ? "\n\n" + feedback(inspectPatch(policy, input)) : "";
  const appendChecks = (body: string) => body + checks;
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
  if (expected && gaps.length) throw new Error("Unexpected review context gaps.");
  const complete = (insufficient: number) =>
    !expected && !insufficient && !gaps.length && input.files.length > 0 && !input.skipped.length;
  // Reserve space for scope, attribution, receipt and optional compliance feedback.
  const github = { repo: ctx.repo, head: auth.head, maxBytes: 64_000 - Buffer.byteLength(checks) };
  const attribution = selected ? `${task.router?.mode} → ${selected.name}` : "";
  if (members && !expected && (selected ? selected.mode === "council" : !task.team)) {
    if (!Array.isArray(report.votes) || report.votes.length !== members.length)
      throw new Error("Invalid votes.");
    const votes = report.votes.map((findings: unknown, index: number) => {
      if (findings === null && task.advisor && members.length === 3 && index === 2) return null;
      return validateFindings({ findings }, input);
    });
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
        gaps,
        github,
        trace: [attribution, summary].filter(Boolean).join("\n\n"),
      },
    );
    await task.api.publish(ctx, auth, appendChecks(body), inline, complete(insufficient));
    return "published";
  }
  const findings = validateFindings({ findings: report.findings }, input);
  if (expected && digest(findings) !== digest([expected]))
    throw new Error("Invalid runtime compatibility report.");
  const { kept, summary, insufficient } = verified([findings]);
  const body = renderComment(input, kept[0] ?? [], undefined, inline, history, {
    style,
    github,
    runtimeOnly: !!expected,
    insufficient,
    gaps,
  });
  const team = selected?.mode === "team" ? selected.name : task.team;
  const lead = selected?.members[0] ?? config;
  const by = expected
    ? "Runtime compatibility check"
    : team
      ? `Team ${team} · ${members?.map((m) => `${m.profile} (${m.provider}/${m.model})`).join(" · ")}`
      : `${lead.provider} · \`${lead.model}\``;
  await task.api.publish(
    ctx,
    auth,
    [
      appendChecks(body),
      input.files.length
        ? details(
            "Review details",
            [by, attribution].filter(Boolean).join(" · "),
            ...(summary ? [summary] : []),
          )
        : "",
    ]
      .filter(Boolean)
      .join("\n\n"),
    inline,
    complete(insufficient),
  );
  return "published";
}
