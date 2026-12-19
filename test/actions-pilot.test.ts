import assert from "node:assert/strict";
import { test } from "node:test";
import { decision, guard } from "../scripts/actions-pilot.ts";

const target = {
  id: 7,
  full_name: "example/hexybot-actions-sandbox",
  private: true,
  default_branch: "main",
};
test("Actions pilot refuses other repositories and changed fixtures", () => {
  const check = (repo: Record<string, unknown>, tree = "fixture") =>
    guard(repo, target.full_name, 7, tree, "fixture");
  check(target);
  for (const change of [
    { private: false },
    { id: 8 },
    { default_branch: "other" },
    { full_name: "example/production" },
  ])
    assert.throws(() => check({ ...target, ...change }));
  assert.throws(() => check(target, "modified"));
});
test("pilot requires Actions on the draft head and surfaces review requests", () => {
  const sha = "a".repeat(40);
  const check = {
    head_sha: sha,
    name: "fixture",
    app: { id: 15368 },
    status: "completed",
    conclusion: "success",
  };
  assert.equal(decision(sha, 1, [check]), "draft-ready");
  assert.equal(decision(sha, 1, [{ ...check, conclusion: "failure" }]), "fix-ci");
  for (const change of [{ head_sha: "b".repeat(40) }, { app: { id: 12 } }])
    assert.equal(decision(sha, 1, [{ ...check, ...change }]), "wait-ci");
  assert.equal(decision(sha, 1, [check], true), "changes-requested");
});

import { readFileSync } from "node:fs";
import { fixtureTree } from "../scripts/actions-pilot.ts";
import { gitHash, treeHash } from "../src/drafts/tree.ts";

test("live sandbox pin matches the local Actions fixture", () => {
  const files = ["source.txt", ".github/workflows/fixture.yml"].map((path) => {
    const bytes = readFileSync(new URL("../scripts/actions-fixture/" + path, import.meta.url));
    return { path, bytes, mode: "100644", sha: gitHash("blob", bytes) };
  });
  assert.equal(treeHash(files), fixtureTree);
});
