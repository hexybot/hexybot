import { execFileSync } from "node:child_process";
import { readFileSync, readlinkSync } from "node:fs";
import { dirname, join, normalize } from "node:path";
import { parse, parseAllDocuments } from "yaml";

export function checkMarkdown(path: string, text: string, files: Set<string>) {
  const failures: string[] = [];
  let fence: string | undefined;
  let block: string[] = [];
  for (const [index, line] of text.split("\n").entries()) {
    const at = `${path}:${index + 1}`;
    if (line.startsWith("```")) {
      if (fence === undefined) {
        fence = line.slice(3).trim();
        block = [];
      } else {
        if (fence === "json") {
          try {
            JSON.parse(block.join("\n"));
          } catch {
            failures.push(`${at} invalid JSON example`);
          }
        }
        fence = undefined;
      }
      continue;
    }
    if (fence !== undefined) {
      block.push(line);
      continue;
    }
    for (const m of line.matchAll(/(?:\]\(|(?:href|src)=")([^\s)"]+)/g)) {
      const target = m[1]?.split("#")[0];
      if (!target || /^(?:https:\/\/|mailto:)/.test(target)) continue;
      if (!files.has(normalize(join(dirname(path), target)))) {
        failures.push(`${at} missing local target ${target}`);
      }
    }
  }
  if (fence !== undefined) failures.push(`${path} unclosed code block`);
  return failures;
}

if (import.meta.main) {
  const files = new Set(
    execFileSync("git", ["ls-files", "-z"], { encoding: "utf8" }).split("\0").filter(Boolean),
  );
  const failures: string[] = [];
  for (const file of files) {
    if (file.endsWith(".md")) {
      failures.push(...checkMarkdown(file, readFileSync(file, "utf8"), files));
    }
    if (file.endsWith(".yml") || file.endsWith(".yaml")) {
      const yaml = readFileSync(file, "utf8");
      if (file.startsWith("runner/mobile/pilot/")) {
        for (const doc of parseAllDocuments(yaml)) {
          failures.push(...doc.errors.map((error) => `${file}: ${error.message}`));
        }
      } else parse(yaml);
    }
  }
  for (const link of ["GEMINI.md", "CLAUDE.md", "QWEN.md"]) {
    if (readlinkSync(link) !== "AGENTS.md") failures.push(`${link} should link to AGENTS.md`);
  }
  if (failures.length) {
    console.error(failures.join("\n"));
    process.exitCode = 1;
  } else {
    console.log("Local links, JSON examples, YAML syntax and agent links passed.");
  }
}
