import { spawnSync } from "node:child_process";
import { isAbsolute } from "node:path";
import { fileURLToPath } from "node:url";
import type { Snapshot } from "./core.ts";
import { profileTask } from "./decision.ts";
import { object, requireValue as ok } from "./github/rest.ts";
import { plan } from "./shadow.ts";

export type Summary = { text: string; files: number };
const categories = [
  "implementation",
  "bugfix",
  "refactor",
  "test_writing",
  "code_review",
  "research",
  "planning",
  "docs_writing",
  "ui_frontend",
  "data_analysis",
  "devops_infra",
  "math_reasoning",
  "chat_simple",
] as const;
export type Category = (typeof categories)[number];

export function summary(input: Snapshot | { task: string; input: unknown }): Summary {
  if ("task" in input) {
    const { title, body } = plan(input.task, input.input).state;
    const excerpt = body.length > 1200 ? `${body.slice(0, 800)} [...] ${body.slice(-400)}` : body;
    return { text: `${title}\n${excerpt}`, files: 0 };
  }
  const { risk, files, bytes } = profileTask({ task: "review", files: input.files });
  return {
    text: `Review a ${risk} change across ${files} files (${bytes} bytes) for regressions and missing tests.`,
    files,
  };
}

// Shadow only. No model IDs, candidate names or execution instructions leave this adapter.
export function profileBatch(
  inputs: Summary[],
  python: string,
  artifacts: string,
  benchmark = false,
) {
  ok(isAbsolute(python) && isAbsolute(artifacts) && inputs.length > 0 && inputs.length <= 200);
  const helper = fileURLToPath(new URL("../scripts/profile-panda.py", import.meta.url));
  const child = spawnSync(python, ["-I", helper, artifacts], {
    input: `${JSON.stringify(inputs)}\n`,
    encoding: "utf8",
    env: {},
    timeout: benchmark ? 60000 : 5000,
    killSignal: "SIGKILL",
    maxBuffer: 65536,
  });
  ok(child.status === 0 && !child.error);
  const rows: unknown = JSON.parse(child.stdout);
  ok(Array.isArray(rows) && rows.length === inputs.length);
  return rows.map((row) => {
    const { category, difficulty, ms } = object(row);
    ok(
      categories.some((c) => c === category) &&
        typeof difficulty === "number" &&
        difficulty >= 1 &&
        difficulty <= 10 &&
        typeof ms === "number" &&
        Number.isFinite(ms) &&
        ms >= 0,
    );
    return {
      category: category as Category,
      difficulty,
      ms,
      suggestedKind: difficulty >= 7 ? "team" : difficulty >= 4 ? "council" : "solo",
    };
  });
}

export function pandaShadow(input: Parameters<typeof summary>[0]) {
  try {
    return profileBatch(
      [summary(input)],
      process.env.HEXYBOT_PANDA_PYTHON ?? "",
      process.env.HEXYBOT_PANDA_ARTIFACTS ?? "",
    )[0];
  } catch {
    return { unavailable: true };
  }
}
