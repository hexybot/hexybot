import { digest, snapshot } from "./core.ts";
import { renderComment, validateFindings } from "./findings.ts";
import type { Context, GitHub } from "./github.ts";
import { type Engine, type Route, review } from "./review.ts";

type Client = Pick<GitHub, "authorize" | "files" | "publish">;
type Action = { id: string; ctx: Context; config: Route } & (
  | { step: "prepare"; api: Client }
  | { step: "reason"; packet: string; engine: Engine }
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
  const run = digest({ repo: ctx.repo, id, actor: ctx.actor, config });
  if (task.step === "reason") {
    const { job, auth, files, hash } = decode(task.packet);
    if (job !== run || !Array.isArray(files)) throw new Error("Stale input.");
    const input = snapshot(files);
    if (hash !== digest({ run, auth, files: input.files }) || input.skipped.length)
      throw new Error("Invalid input.");
    const findings = input.files.length ? await review(input, task.engine) : [];
    return encode({ hash, findings });
  }
  const auth = await task.api.authorize(ctx);
  const input = snapshot(await task.api.files(ctx, auth));
  const hash = digest({ run, auth, files: input.files });
  if (task.step === "prepare") return encode({ job: run, auth, files: input.files, hash });

  // Reconstruct the line map from GitHub. Only the findings cross the model boundary.
  const report = decode(task.report);
  if (hash !== report.hash) throw new Error("Stale review.");
  const findings = validateFindings({ findings: report.findings }, input);
  const body = renderComment(input, findings);
  await task.api.publish(
    ctx,
    auth,
    `${body}\n\nCommit ${auth.head.slice(0, 12)} · ${config.provider} · \`${config.model}\``,
  );
  return "published";
}
