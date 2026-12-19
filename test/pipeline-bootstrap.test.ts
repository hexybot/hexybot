import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { parse } from "yaml";
import { bootstrapPipelines } from "../src/automation/pipeline-bootstrap.ts";

test("pipeline setup discovers committed candidates and prepares reviewable files without overwriting", (t) => {
  const root = mkdtempSync(join(tmpdir(), "hexybot-bootstrap-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const git = (...args: string[]) => execFileSync("git", args, { cwd: root, stdio: "ignore" });
  git("init");
  mkdirSync(join(root, "packages/app/ios"), { recursive: true });
  mkdirSync(join(root, "qa"));
  mkdirSync(join(root, ".github/workflows"), { recursive: true });
  writeFileSync(join(root, "packages/app/ios/App.swift"), "// Fixture");
  writeFileSync(join(root, "qa/ios.sh"), "exit 0\n");
  writeFileSync(
    join(root, ".github/workflows/release.yml"),
    "on:\n  workflow_dispatch:\n    inputs:\n      sha:\n        type: string\n        required: true\njobs:\n  deploy:\n    runs-on: ubuntu-latest\n",
  );
  git("add", ".");
  git(
    "-c",
    "user.name=Bootstrap",
    "-c",
    "user.email=setup@example.invalid",
    "commit",
    "-m",
    "fixture",
  );

  writeFileSync(
    join(root, ".github/workflows/android.yml"),
    "on: pull_request\njobs:\n  check:\n    runs-on: ubuntu-latest\n",
  );
  writeFileSync(
    join(root, ".github/workflows/unmarked.yml"),
    "on:\n  workflow_dispatch:\n    inputs:\n      candidate_sha: {type: string, required: true}\njobs:\n  check:\n    runs-on: ubuntu-latest\n",
  );
  writeFileSync(
    join(root, ".github/workflows/publish.prod.yml"),
    readFileSync(join(root, ".github/workflows/release.yml"), "utf8"),
  );
  git("add", ".github/workflows");
  git(
    "-c",
    "user.name=Bootstrap",
    "-c",
    "user.email=setup@example.invalid",
    "commit",
    "-m",
    "android",
  );
  const discovery = bootstrapPipelines(root);
  assert.ok(discovery.platforms.includes("ios"));
  assert.deepEqual(discovery.mobile.ios.paths, ["packages/app/ios/App.swift"]);
  assert.equal(
    discovery.workflows.find(({ path }) => path.endsWith("release.yml"))?.releaseInput,
    true,
  );
  const config = {
    ios: "qa/ios.sh",
    android: "qa/ios.sh",
    release: {
      repositoryId: 10,
      operators: [9],
      workflow: 11,
      path: ".github/workflows/release.yml",
      checks: [{ name: "Project checks", app: 12 }],
    },
  };
  const template = readFileSync(new URL("../examples/governance.yml", import.meta.url), "utf8");
  const plan = bootstrapPipelines(root, config, false, template);
  const adopted = bootstrapPipelines(root, {
    android: { workflow: 20, path: ".github/workflows/android.yml", jobs: ["Check Android"] },
  });
  assert.deepEqual(adopted.files, {});
  assert.equal(adopted.verification[0]?.workflow, 20);
  assert.deepEqual(plan.verification[0]?.paths, ["**", "qa/ios.sh"]);
  assert.throws(() =>
    bootstrapPipelines(root, {
      ios: { workflow: 20, path: ".github/workflows/android.yml", jobs: ["check"] },
      android: { workflow: 20, path: ".github/workflows/android.yml", jobs: ["check"] },
    }),
  );
  assert.throws(
    () =>
      bootstrapPipelines(root, {
        ios: {
          workflow: 30,
          path: ".github/workflows/unmarked.yml",
          jobs: ["check"],
          dispatch: true,
        },
      }),
    /revision marker/,
  );
  assert.throws(() =>
    bootstrapPipelines(
      root,
      {
        release: { ...config.release, path: ".github/workflows/publish.prod.yml" },
      },
      false,
      template,
    ),
  );
  const ios = ".github/workflows/hexybot-ios.yml";
  for (const [platform, runner] of [
    ["ios", "macos-15"],
    ["android", "ubuntu-24.04"],
  ]) {
    const path = `.github/workflows/hexybot-${platform}.yml`;
    const workflow = parse(plan.files[path] ?? "");
    assert.deepEqual(workflow.on, {
      workflow_dispatch: { inputs: { candidate_sha: { type: "string", required: true } } },
    });
    assert.deepEqual(workflow.permissions, { contents: "read" });
    const job = workflow.jobs.simulator;
    assert.equal(job["runs-on"], runner);
    assert.match(job.if, /refs\/heads/);
    assert.match(job.if, /HEXYBOT_REPOSITORIES/);
    assert.deepEqual(job.steps[1].with, {
      ref: `\${{ inputs.candidate_sha }}`,
      "persist-credentials": false,
    });
    assert.equal(
      job.steps[2].name,
      `HexyBot verified \${{ inputs.candidate_sha }} attempt \${{ github.run_attempt }}`,
    );
    assert.match(job.steps[3].run, /bash -- 'qa\/ios.sh'/);
    assert.equal(job.steps[4].with["retention-days"], 7);
    assert.match(job.steps[4].with.path, /runner\.temp.*report\.md/);
    assert.deepEqual(plan.verification.find((binding) => binding.path === path)?.jobs, [job.name]);
  }
  const releaseWorkflow = parse(plan.files[".github/workflows/hexybot-governance.yml"] ?? "");
  assert.deepEqual(Object.keys(releaseWorkflow.jobs), ["release"]);
  assert.deepEqual(releaseWorkflow.jobs.release, parse(template).jobs.release);
  const dispatch = releaseWorkflow.on.workflow_dispatch.inputs;
  assert.deepEqual(dispatch.operation.options, ["release"]);
  assert.equal(dispatch.operation.default, "release");
  assert.equal(dispatch.pr, undefined);
  assert.equal(releaseWorkflow.jobs.release.environment, "hexybot-release");
  assert.equal(plan.governance?.release.enabled, false);
  assert.throws(() => readFileSync(join(root, ios)));
  const occupied = join(root, ".github/workflows/hexybot-governance.yml");
  writeFileSync(occupied, "# owner file\n");
  assert.throws(() => bootstrapPipelines(root, config, true, template), /already exists/);
  assert.equal(readFileSync(occupied, "utf8"), "# owner file\n");
  assert.throws(() => readFileSync(join(root, ios)));
  unlinkSync(occupied);
  bootstrapPipelines(root, config, true, template);
  assert.equal(readFileSync(join(root, ios), "utf8"), plan.files[ios]);
  assert.throws(() => bootstrapPipelines(root, config, true, template));
  assert.throws(() => bootstrapPipelines(root, { android: "qa/../ios.sh" }, true));
});
