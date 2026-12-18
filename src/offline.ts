import { execFileSync } from "node:child_process";
import { object, requireValue as ok } from "./github/rest.ts";
import { committedFiles } from "./local/staged.ts";
import { analyze } from "./quality/index.ts";

export async function offline(cwd: string, eventName: string, event: unknown, head: string) {
  const sha = /^[a-f0-9]{40}(?:[a-f0-9]{24})?$/;
  ok(sha.test(head));
  let base: unknown;
  if (eventName === "pull_request") base = object(object(object(event).pull_request).base).sha;
  else if (eventName === "push") base = object(event).before;
  else if (eventName === "workflow_dispatch")
    base = execFileSync("git", ["rev-parse", "--verify", `${head}^1`], {
      cwd,
      encoding: "utf8",
      stdio: "pipe",
    }).trim();
  else throw new Error("Unsupported offline event.");
  ok(typeof base === "string" && sha.test(base));
  const title = "## HexyBot offline review";
  if (/^0+$/.test(base)) return `${title}\n\nSkipped because the push has no previous revision.`;
  const raw = committedFiles(cwd, base, head);
  const source = raw.filter((file) => /\.[cm]?[jt]sx?$/.test(file.path));
  const { findings, coverage: c } = await analyze(source);
  const lines = [
    title,
    "",
    `\`${base.slice(0, 12)}\` → \`${head.slice(0, 12)}\` · JavaScript and TypeScript · No model calls`,
    "",
    `${c.reviewedFiles} files reviewed · ${c.scannedLines} added lines · ${findings.length} findings`,
    "",
    `${raw.length - source.length} files outside scope · ${c.skipped.length} files skipped · ${c.diagnosticsOmitted} findings omitted`,
  ];
  if (c.skipped.length || c.diagnosticsOmitted) lines.push("", "**Coverage is incomplete.**");
  for (const f of findings) {
    const path = /^[\w./ -]+$/.test(f.path) ? f.path : "[hidden]";
    lines.push("", `- \`${path}:${f.line}\` — ${f.title}. ${f.suggestion}`);
  }
  return lines.join("\n");
}
