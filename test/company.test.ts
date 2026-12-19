import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { companyConfig } from "../scripts/company.ts";
import { policy } from "../src/automation/policy.ts";

const example = JSON.parse(
  readFileSync(new URL("../examples/company.json", import.meta.url), "utf8"),
);

test("company setup writes gateway policies and receipt-only Worker routes for one installation", () => {
  const { policies, routes } = companyConfig(example);
  assert.equal(policies.length, 2);
  assert.equal(new Set(policies.map(({ alias }) => alias)).size, 2);
  for (const [index, { value }] of policies.entries()) {
    const parsed = policy(value);
    assert.equal(parsed.enabled, false);
    assert.equal(parsed.mode, "triage");
    assert.equal(parsed.publicIntake, false);
    assert.deepEqual(routes[index], {
      installation: parsed.installation,
      repoId: parsed.repoId,
      repo: parsed.repo,
    });
  }
});

test("company setup rejects mixed organizations, duplicates and unexpected settings", () => {
  for (const repo of [
    { repo: "other-org/backend" },
    { repoId: example.repositories[0].repoId },
    { repo: example.repositories[0].repo.toUpperCase() },
    { alias: example.repositories[0].alias },
    { enabled: true },
    { alias: "../unsafe" },
  ]) {
    assert.throws(() =>
      companyConfig({
        ...example,
        repositories: [example.repositories[0], { ...example.repositories[1], ...repo }],
      }),
    );
  }
});
