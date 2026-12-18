import { digest, type Snapshot, snapshot } from "./core.ts";
import { collect, summarize } from "./council.ts";
import { type Finding, type InlineComment, renderComment, validateFindings } from "./findings.ts";
import type { Context, GitHub } from "./github.ts";
import type { Profile } from "./profiles.ts";
import { type Engine, type Route, review } from "./review.ts";
import { teamEngine } from "./teams.ts";

type Client = Pick<GitHub, "authorize" | "files" | "publish"> & Partial<Pick<GitHub, "nodeMajor">>;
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
    suggestion: `Close or revise this types-only PR. Keep @types/node on major ${node} until the runtime migration is verified.`,
  };
}
type Action = { id: string; ctx: Context; config: Route; members?: Profile[]; team?: string } & (
  | { step: "prepare"; api: Client }
  | { step: "reason"; packet: string; engine: Engine; worker?: (member: Profile) => Engine }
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

export async function phase(task: Action): Promise<string> {
  const { ctx, id, config } = task;
  const run = digest({
    repo: ctx.repo,
    id,
    actor: ctx.actor,
    config,
    members: task.members,
    team: task.team,
    inlineBotId: ctx.inlineBotId,
  });
  if (task.step === "reason") {
    const { job, auth, files, hash, node } = decode(task.packet);
    if (job !== run || !Array.isArray(files)) throw new Error("Stale input.");
    const input = snapshot(files);
    if (hash !== digest({ run, auth, files: input.files, node }) || input.skipped.length)
      throw new Error("Invalid input.");
    const incompatible = ctx.handle ? compatibility(input, node) : undefined;
    if (task.members && !incompatible) {
      if (!task.worker) throw new Error("Missing worker.");
      if (task.team)
        return encode({
          hash,
          findings: input.files.length
            ? await review(input, teamEngine(task.members, task.worker))
            : [],
        });
      return encode({ hash, votes: await collect(input, task.members, task.worker) });
    }
    const findings = incompatible
      ? [incompatible]
      : input.files.length
        ? await review(input, task.engine)
        : [];
    return encode({ hash, findings });
  }
  const auth = await task.api.authorize(ctx);
  const input = snapshot(await task.api.files(ctx, auth));
  const node =
    ctx.handle && newerNodeTypes(input) ? await task.api.nodeMajor?.(ctx, auth) : undefined;
  const hash = digest({ run, auth, files: input.files, node });
  if (task.step === "prepare") return encode({ job: run, auth, files: input.files, hash, node });

  // Reconstruct the line map from GitHub. Only the findings cross the model boundary.
  const report = decode(task.report);
  if (hash !== report.hash) throw new Error("Stale review.");
  const inline: InlineComment[] | undefined = ctx.inlineBotId ? [] : undefined;
  const expected = ctx.handle ? compatibility(input, node) : undefined;
  if (task.members && !task.team && !expected) {
    const body = summarize(input, task.members, report.votes, inline);
    await task.api.publish(ctx, auth, `${body}\n\nCommit ${auth.head.slice(0, 12)}`, inline);
    return "published";
  }
  const findings = validateFindings({ findings: report.findings }, input);
  if (expected && digest(findings) !== digest([expected]))
    throw new Error("Invalid runtime compatibility report.");
  const body = renderComment(input, findings, undefined, inline);
  const by = expected
    ? "Runtime compatibility check"
    : task.team
      ? `Team ${task.team} · ${task.members?.map((m) => `${m.profile} (${m.provider}/${m.model})`).join(" · ")}`
      : `${config.provider} · \`${config.model}\``;
  await task.api.publish(ctx, auth, `${body}\n\nCommit ${auth.head.slice(0, 12)} · ${by}`, inline);
  return "published";
}
