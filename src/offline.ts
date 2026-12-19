import { execFileSync } from "node:child_process";
import { severityLabel } from "./findings.ts";
import { object, requireValue as ok } from "./github/rest.ts";
import { committedFiles } from "./local/staged.ts";
import { count } from "./presentation.ts";
import { analyze } from "./quality/index.ts";

export async function offline(cwd: string, eventName: string, event: unknown, head: string) {
  const sha = /^[a-f0-9]{40}(?:[a-f0-9]{24})?$/;
  ok(sha.test(head));
  let base: unknown;
  if (eventName === "pull_request") {
    const reportedBase = object(object(object(event).pull_request).base).sha;
    ok(typeof reportedBase === "string" && sha.test(reportedBase));
    // GitHub regenerates the synthetic merge when the base advances. The
    // webhook payload can still name the older base.
    const commit = execFileSync("git", ["cat-file", "commit", head], {
      cwd,
      encoding: "utf8",
      maxBuffer: 1024 * 1024,
      stdio: "pipe",
    });
    const parents =
      commit
        .split("\n\n", 1)[0]
        ?.split("\n")
        .filter((line) => line.startsWith("parent "))
        .map((line) => line.slice(7)) ?? [];
    base = parents.length === 2 ? parents[0] : reportedBase;
  } else if (eventName === "push") base = object(event).before;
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
  const findings: Awaited<ReturnType<typeof analyze>>["findings"] = [];
  let reviewedFiles = 0,
    scannedLines = 0,
    skipped = 0,
    diagnosticsOmitted = 0;
  // Give each offline file its own patch budget without expanding model inputs.
  for (const file of source) {
    const result = await analyze([file]);
    const selected = result.findings.slice(0, 50 - findings.length);
    findings.push(...selected);
    reviewedFiles += result.coverage.reviewedFiles;
    scannedLines += result.coverage.scannedLines;
    skipped += result.coverage.skipped.length;
    diagnosticsOmitted +=
      result.coverage.diagnosticsOmitted + result.findings.length - selected.length;
  }
  const lines = [
    title,
    "",
    `\`${base.slice(0, 12)}\` → \`${head.slice(0, 12)}\` · JavaScript and TypeScript · No model calls · Tests weren’t run by this scan.`,
    "",
    `${count(reviewedFiles, "file")} reviewed · ${count(scannedLines, "added line")} · ${count(findings.length, "finding")}`,
    "",
    `${count(raw.length - source.length, "file")} outside scope · ${count(skipped, "file")} skipped · ${count(diagnosticsOmitted, "finding")} omitted`,
  ];
  if (!reviewedFiles)
    lines.push("", "**Review skipped.** No eligible JavaScript or TypeScript files were analyzed.");
  if (skipped || diagnosticsOmitted) lines.push("", "**Coverage is incomplete.**");
  const groups = new Map<string, string[]>();
  for (const f of findings) {
    const path = /^[\w./ -]+$/.test(f.path) ? f.path : "[hidden]";
    const message = `**${severityLabel[f.severity]} · ${f.title}**\n\n**Suggested fix** · ${f.suggestion}`;
    const locations = groups.get(message) ?? [];
    locations.push(`\`${path}:${f.line}\``);
    groups.set(message, locations);
  }
  for (const [message, locations] of groups) {
    lines.push("", message, "", locations.join(" · "));
  }
  return lines.join("\n");
}
