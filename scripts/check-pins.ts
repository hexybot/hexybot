import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { parse } from "yaml";
import { pinPlan } from "./pin-plan.ts";

for (const name of ["follow", "hosted-draft"] as const) {
  const plans = [".github/workflows", "examples"].map((dir) => {
    const workflow = parse(readFileSync(`${dir}/${name}.yml`, "utf8"));
    return pinPlan(name, workflow.jobs[name === "follow" ? "follow" : "preview"].steps);
  });
  assert.deepEqual(plans[0], plans[1]);
  const plan = plans[0];
  assert.ok(plan);
  const cwd = mkdtempSync(join(tmpdir(), "hexy-pin-"));
  try {
    const env = { PATH: [dirname(process.execPath), process.env.PATH].join(delimiter), HOME: cwd };
    const run = (cmd: string, args: string[]) =>
      execFileSync(cmd, args, { cwd, env, timeout: 120000, encoding: "utf8" });
    run("git", ["init", "-q"]);
    run("git", ["fetch", "--quiet", "--depth=1", process.cwd(), plan.pin]);
    run("git", ["checkout", "-q", "--detach", plan.pin]);
    if (plan.install) run("npm", ["ci", "--ignore-scripts", "--no-audit", "--no-fund"]);
    writeFileSync(join(cwd, "event.json"), JSON.stringify({ inputs: { pr: 5 } }));
    const output = execFileSync(
      process.execPath,
      ["--import", resolve("scripts/pin-fixture.ts"), plan.script],
      {
        cwd,
        timeout: 30000,
        encoding: "utf8",
        env: {
          ...env,
          GITHUB_REPOSITORY: "example/repo",
          GITHUB_REPOSITORY_ID: "7",
          GITHUB_EVENT_NAME: "workflow_dispatch",
          GITHUB_EVENT_PATH: "event.json",
          GITHUB_STEP_SUMMARY: "summary",
          GITHUB_RUN_ID: "123",
          GITHUB_RUN_ATTEMPT: "1",
          GITHUB_ACTOR: "maintainer",
          GITHUB_TRIGGERING_ACTOR: "maintainer",
          GITHUB_REF: "refs/heads/main",
          GH_TOKEN: "synthetic",
          HEXYBOT_ISSUE: "5",
          HEXYBOT_FOLLOW: JSON.stringify({
            owners: [9],
            reviewers: [],
            approvals: 0,
            checks: [{ name: "CI", app: 42 }],
          }),
          HEXYBOT_DRAFT_POLICY: JSON.stringify({
            repo: "example/repo",
            repoId: 7,
            installation: 3,
            owners: [9],
            mode: "approval",
            maxCalls: 1,
            enabled: true,
            paths: ["src/math.js"],
            image: "node@sha256:" + "b".repeat(64),
            check: ["node", "--test"],
          }),
        },
      },
    );
    const summary = readFileSync(join(cwd, "summary"), "utf8");
    if (name === "follow") {
      assert.equal(output.trim(), "changes-requested");
      assert.match(summary, /PR author/);
    } else {
      assert.ok(summary.includes(plan.pin));
      assert.match(summary, /Draft awaiting approval/);
      assert.match(summary, /`[a-f0-9]{64}`/);
    }
    console.log(name, plan.pin, "passed");
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}
