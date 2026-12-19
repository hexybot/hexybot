import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { simulate } from "../src/decision.ts";
import { routes } from "../src/router.ts";

const cases = [
  ["issue", "Summarize a request for a new button.", "chat_simple", "solo"],
  ["qa", "Summarize reproduction steps from a QA report.", "docs_writing", "solo"],
  ["ci", "Investigate an intermittent timeout in a build job.", "devops_infra", "council"],
  ["maintenance", "List the pending dependency updates.", "chat_simple", "solo"],
  ["draft", "Plan the addition of a file upload API with tests.", "planning", "council"],
  ["agent", "Diagnose a worker that repeats failed edits.", "bugfix", "council"],
  ["feedback", "Summarize a review comment.", "chat_simple", "solo"],
  ["release", "Write release notes for an export option.", "docs_writing", "solo"],
  ["review", "Review a single documentation fix.", "code_review", "solo", "README.md"],
  [
    "review",
    "Review a billing change for duplicate charges.",
    "code_review",
    "council",
    "billing.ts",
  ],
  ["review", "Check migration rollback safety.", "code_review", "council", "migration.ts"],
  ["review", "Review a refactor across six modules.", "code_review", "team", "a,b,c,d,e,f"],
] as const;
const config = JSON.parse(
  readFileSync(new URL("../examples/router.json", import.meta.url), "utf8"),
);
const menu = routes(config, "auto");
const results = cases.map(([task, text, category, expected, paths]) => {
  const files = paths?.split(",").map((path) => ({ path }));
  const input = files ? { task, files } : { task, title: text, body: "" };
  const ranked = simulate(menu.plans, "auto", input);
  const chosen = ranked.ranking[0];
  return {
    task,
    expected,
    actual: chosen?.kind,
    calls: chosen?.calls,
    text,
    category,
    files: files?.length ?? 0,
  };
});
const panda = process.argv[2]
  ? JSON.parse(
      execFileSync(process.argv[2], ["-I", "scripts/profile-panda.py", process.argv[3] ?? ""], {
        input: JSON.stringify(results),
        encoding: "utf8",
        timeout: 60000,
      }),
    )
  : undefined;
console.log(
  JSON.stringify({
    cases: results.length,
    providerCalls: 0,
    misses: results.filter((r) => r.actual !== r.expected).length,
    workerCalls: results.reduce((s, r) => s + (r.calls ?? 0), 0),
    panda,
  }),
);
