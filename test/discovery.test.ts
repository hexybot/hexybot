import assert from "node:assert/strict";
import test from "node:test";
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
