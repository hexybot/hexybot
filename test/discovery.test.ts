import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { inspectWorkflow } from "../src/sources/discovery.ts";

test("inventory separates dynamic runners and sensitive jobs without echoing workflow bodies", () => {
  const summary = inspectWorkflow(`on:
  workflow_dispatch:
    inputs:
      candidate_sha: {type: string, required: true}
jobs:
  ios:
    runs-on: macos-26
    steps:
      - run: echo hidden
  android:
    runs-on: \${{ matrix.runner }}
    environment: staging
    steps:
      - run: echo \${{ secrets.hidden }}
`);
  assert.deepEqual(summary, {
    events: ["workflow_dispatch"],
    candidateInput: true,
    requiredDispatchInputs: ["candidate_sha"],
    sensitive: true,
    jobs: [
      { id: "ios", runners: ["macos-26"] },
      { id: "android", runners: ["dynamic"] },
    ],
  });
  assert.deepEqual(
    inspectWorkflow("on: [pull_request]\njobs: {check: {runs-on: ubuntu-latest}}")?.events,
    ["pull_request"],
  );
  assert.equal(inspectWorkflow("jobs: [oops"), null);
});

test("workflow inventory distinguishes dispatch jobs and unsupplied required inputs", () => {
  const summary = inspectWorkflow(`on:
  workflow_dispatch:
    inputs:
      candidate_sha: {type: string, required: true}
      sha: {type: string, required: true}
      environment: {type: string, required: true}
jobs:
  simulator:
    name: Simulator tests
    runs-on: macos-15
    steps:
      - name: HexyBot verified \${{ inputs.candidate_sha }} attempt \${{ github.run_attempt }}
        run: exit 0
`);
  assert.deepEqual(summary?.requiredDispatchInputs, ["candidate_sha", "sha", "environment"]);
  assert.deepEqual(summary?.jobs[0]?.candidateMarker, true);
  assert.equal(summary?.releaseInput, undefined);
});

import { selectionLimits } from "../src/drafts/preflight.ts";

test("sparse limits count selected files only and identify oversized generated code", () => {
  const files = [
    { path: "main.ts", size: 2 },
    { path: "generated.ts", size: 3000000 },
  ];
  assert.deepEqual(selectionLimits(files, ["main.ts"]), []);
  assert.deepEqual(selectionLimits(files, ["generated.ts"]), ["blob-size"]);
  assert.deepEqual(selectionLimits(files, ["absent"]), ["missing-path"]);
});

import { workflowIds } from "../src/sources/discovery.ts";

test("workflow inventory pairs only active workflow IDs with identical default-branch files", async () => {
  const path = ".github/workflows/check.yml",
    sha = "a".repeat(40);
  const get = async (url: string) =>
    url.includes("/contents/")
      ? [{ path, sha, type: "file" }]
      : {
          workflows: [
            { id: 22, path, state: "active" },
            { id: 33, path, state: "disabled_manually" },
          ],
        };
  const ids = await workflowIds(get, sha);
  assert.equal(ids(path, sha), 22);
  assert.equal(ids(path, "b".repeat(40)), undefined);
  assert.equal(ids(".github/workflows/other.yml", sha), undefined);
});

test("discovery finds committed repository guidance and stacks without reading their contents", (t) => {
  const root = mkdtempSync(join(tmpdir(), "hexy-discovery-"));
  t.after(() => rmSync(root, { force: true, recursive: true }));
  const git = (...args: string[]) => execFileSync("git", args, { cwd: root, stdio: "pipe" });
  git("init", "-q");
  const paths = [
    ".buildkite/pipeline.yml",
    ".github/instructions/backend.instructions.md",
    ".github/instructions/services/api.instructions.md",
    "AGENTS.md",
    "README.md",
    "docs/deploy.md",
    "docs/reference.html",
    "infra/AGENTS.md",
    "infra/main.tf",
    "infra/private.tfstate",
    "infra/secrets.tf",
    "web/index.html",
    "web/vite.config.ts",
    "web/package.json",
    "api/go.mod",
    "api/Dockerfile",
    ".github/workflows/build.yml",
    ".gitlab-ci.yml",
  ];
  for (const path of paths) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(
      join(root, path),
      path === ".github/workflows/build.yml"
        ? "on: [pull_request]\njobs: {check: {runs-on: ubuntu-latest}}\n"
        : "synthetic text stays in the repository\n",
    );
  }
  git("add", ".");
  git("-c", "user.name=Fixture", "-c", "user.email=test@example.com", "commit", "-qm", "fixture");
  writeFileSync(join(root, "Jenkinsfile"), "untracked and ignored");
  mkdirSync(join(root, "fake"), { recursive: true });
  symlinkSync("../README.md", join(root, "fake", "AGENTS.md"));
  git("add", "fake/AGENTS.md");
  git("-c", "user.name=Fixture", "-c", "user.email=test@example.com", "commit", "-qm", "link");
  const output = execFileSync(
    process.execPath,
    [fileURLToPath(new URL("../scripts/discover.ts", import.meta.url))],
    {
      cwd: root,
      encoding: "utf8",
    },
  );
  const report = JSON.parse(output);
  assert.deepEqual(report.context, {
    documents: {
      paths: [
        ".github/instructions/backend.instructions.md",
        ".github/instructions/services/api.instructions.md",
        "AGENTS.md",
        "README.md",
        "docs/deploy.md",
        "infra/AGENTS.md",
      ],
      count: 6,
    },
    automation: {
      paths: [".buildkite/pipeline.yml", ".github/workflows/build.yml", ".gitlab-ci.yml"],
      count: 3,
    },
    stacks: {
      infrastructure: { paths: ["infra/main.tf"], count: 1 },
      containers: { paths: ["api/Dockerfile"], count: 1 },
      web: { paths: ["web/index.html", "web/vite.config.ts"], count: 2 },
      application: { paths: ["api/go.mod", "web/package.json"], count: 2 },
    },
  });
  assert.equal(report.workflows[0].info.events[0], "pull_request");
  assert.doesNotMatch(output, /private\.tfstate|secrets\.tf|synthetic text|Jenkinsfile/);
});
