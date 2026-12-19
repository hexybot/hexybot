import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { bootstrapPipelines } from "../src/automation/pipeline-bootstrap.ts";

test("pipeline setup discovers committed candidates and prepares reviewable files without overwriting", (t) => {
  const root = mkdtempSync(join(tmpdir(), "hexybot-bootstrap-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const git = (...args: string[]) => execFileSync("git", args, { cwd: root, stdio: "ignore" });
  git("init");
  mkdirSync(join(root, "ios"));
  mkdirSync(join(root, "qa"));
  mkdirSync(join(root, ".github/workflows"), { recursive: true });
  writeFileSync(join(root, "ios/App.swift"), "// Fixture");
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
  git("add", ".github/workflows/android.yml");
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
  assert.equal(
    discovery.workflows.find(({ path }) => path.endsWith("release.yml"))?.releaseInput,
    true,
  );
  const config = {
    ios: "qa/ios.sh",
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
  const ios = ".github/workflows/hexybot-ios.yml";
  assert.match(plan.files[ios] ?? "", /candidate_sha/);
  assert.equal(plan.governance?.release.enabled, false);
  assert.throws(() => readFileSync(join(root, ios)));
  bootstrapPipelines(root, config, true, template);
  assert.equal(readFileSync(join(root, ios), "utf8"), plan.files[ios]);
  assert.throws(() => bootstrapPipelines(root, config, true, template));
  assert.throws(() => bootstrapPipelines(root, { android: "qa/../ios.sh" }, true));
});
