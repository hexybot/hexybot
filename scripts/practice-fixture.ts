import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { digest } from "../src/core.ts";

import type { Operator } from "../src/practice.ts";

export function fixture() {
  const cwd = mkdtempSync(join(tmpdir(), "practice-"));
  const cleanup = () => rmSync(cwd, { recursive: true, force: true });
  try {
    const git = (...args: string[]) =>
      execFileSync("git", ["-c", "core.hooksPath=/dev/null", ...args], {
        cwd,
        encoding: "utf8",
        env: { PATH: process.env.PATH, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" },
      }).trim();
    git("init", "-q");
    const path = "value.ts";
    function commit(i: number) {
      writeFileSync(join(cwd, path), `export const value = ${i};\n`);
      git("add", path);
      git(
        "-c",
        "user.name=Test",
        "-c",
        "user.email=test@example.org",
        "-c",
        "commit.gpgsign=false",
        "commit",
        "-qm",
        "practice",
      );
      return git("rev-parse", "HEAD");
    }
    commit(0);
    const scope = { ownerId: 1, repoId: 2 };
    const tasks = ["repair", "feature", "review", "clean", "repair", "feature", "repair"].map(
      (kind, i) => {
        if (i === 2) commit(12);
        return {
          id: i + 1 + (i >= 2 ? 10 : 0),
          revision: commit(i + 1 + (i >= 2 ? 10 : 0)),
          path,
          kind,
          split: i < 2 ? "training" : "holdout",
          topic: "validation",
          goal: "Increment the value",
        };
      },
    );
    const plan = { ...scope, tasks };
    const operator: Operator = {
      ...scope,
      cwd,
      approvedPlanDigest: digest(plan),
      maxCalls: 30,
      maxCostMicros: 30,
      perCallMicros: 1,
      baseline: async (system, data) => {
        if (data.includes('"patch"')) return { text: '{"findings":[]}', costMicros: 1 };
        const { source } = JSON.parse(data);
        const text = system.includes("invalid and missing")
          ? source.replace(/\d+/, (n: string) => String(Number(n) + 1))
          : source;
        return { text, costMicros: 1 };
      },
      verify: async (id, source) => source === `export const value = ${id};\n`,
      matches: () => false,
    };
    return { operator, plan, git, cleanup };
  } catch (error) {
    cleanup();
    throw error;
  }
}
