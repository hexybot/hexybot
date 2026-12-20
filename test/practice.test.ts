import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { fixture as synthetic } from "../scripts/practice-fixture.ts";
import { digest } from "../src/core.ts";
import { RegressionObserved } from "../src/drafts/sandbox.ts";
import { gradeFindings, practice, sandboxVerifier } from "../src/practice.ts";

function fixture(t: TestContext) {
  const f = synthetic();
  t.after(f.cleanup);
  return f;
}
test("practice carves history, tests guidance on unseen tasks and never publishes", async (t) => {
  const { operator, plan, git } = fixture(t);
  const report = await practice(plan, operator);
  assert.deepEqual(report.add, ["validation"]);
  assert.equal(report.comparison.samples, 5);
  assert.equal(report.comparison.candidate.verified, 4);
  assert.equal(report.comparison.candidate.missed, 1);
  assert.equal(report.candidate.certified, false);
  assert.equal(report.retrospectives.length, 1);
  assert.equal(git("status", "--porcelain"), "");
  assert.doesNotMatch(JSON.stringify(report), /export const/);
});
test("reject mixed scope, leakage and insufficient reservations before inference", async (t) => {
  const { operator, plan } = fixture(t);
  let calls = 0;
  operator.baseline = async () => {
    calls++;
    throw Error();
  };
  const other = { ...plan, repoId: 9 };
  await assert.rejects(practice(other, { ...operator, approvedPlanDigest: digest(other) }));
  await assert.rejects(practice(plan, { ...operator, maxCalls: 1 }));
  await assert.rejects(practice(plan, { ...operator, maxCostMicros: 1 }));
  plan.tasks[2]!.revision = plan.tasks[0]!.revision;
  operator.approvedPlanDigest = digest(plan);
  await assert.rejects(practice(plan, operator));
  assert.equal(calls, 0);
});

test("a certified challenger diagnoses the reverse patch, leaves controls clean and recovers", async (t) => {
  const { plan, operator } = fixture(t);
  let inject = true;
  operator.matches = (id, f) => id === 13 && f.line === 1 && f.title === "Wrong value";
  operator.experiment = {
    kind: "specialist",
    provider: async (_, data) => {
      const input = JSON.parse(data);
      if (Array.isArray(input)) {
        const patch = input[0].patch;
        const findings = patch.includes("+export const value = 12;")
          ? [
              {
                path: "value.ts",
                line: 1,
                severity: "medium",
                title: "Wrong value",
                evidence: "Returns twelve instead of thirteen.",
                suggestion: "Restore thirteen.",
              },
            ]
          : [];
        return { text: JSON.stringify({ findings }), costMicros: 1 };
      }
      assert.equal(input.revision, undefined);
      const text =
        inject && input.source.includes("14;") && !input.rejected
          ? input.source
          : input.source.replace(/\d+/, (n: string) => String(Number(n) + 1));
      return { text, costMicros: 1 };
    },
  };
  const result = await practice(plan, operator);
  assert.equal(result.candidate.certified, true);
  assert.equal(result.candidate.recovered, 1);
  assert.equal(result.candidate.firstPass, 4);
  assert.equal(result.comparison.candidate.confirmed, 1);
  assert.equal(result.comparison.candidate.falsePositives, 0);
  assert.equal(result.candidate.recovery, "untested");
  inject = false;
  const perfect = await practice(plan, { ...operator, recoveryTask: 15 });
  assert.equal(perfect.candidate.firstPass, 5);
  assert.equal(perfect.candidate.certified, true);
  assert.equal(perfect.candidate.recovery, "passed");
  assert.equal(perfect.baseline.recovery, "failed");
  assert.equal(perfect.comparison.candidate.costMicros, 5);
  assert.equal(perfect.spent, perfect.comparison.baseline.costMicros + 5 + 4 + 2);
  await assert.rejects(practice(plan, { ...operator, recoveryTask: 13 }));
});
test("pruning a useful reminder fails the regression gate", async (t) => {
  const { plan, operator } = fixture(t);
  const result = await practice(plan, {
    ...operator,
    guidance: ["validation"],
    experiment: { kind: "prune", remove: "validation" },
  });
  assert.deepEqual(result.remove, ["validation"]);
  assert.equal(result.comparison.regressions, 3);
  assert.equal(result.comparison.recommend, false);
});
test("reject vacuous checks before calling the provider", async (t) => {
  const { plan, operator } = fixture(t);
  let called = false;
  await assert.rejects(
    practice(plan, {
      ...operator,
      verify: async () => true,
      baseline: async () => {
        called = true;
        throw Error();
      },
    }),
  );
  assert.equal(called, false);
});

test("refuse a changed plan and unpinned practice checks", async (t) => {
  const { operator, plan } = fixture(t);
  plan.tasks[0]!.goal = "Changed";
  await assert.rejects(practice(plan, operator));
  assert.throws(() => sandboxVerifier("image:latest", ["check"]));
});
test("sandbox only receives the candidate, distinguishes expected failures and cleans up", async () => {
  let root = "";
  const verify = sandboxVerifier(
    "example@sha256:" + "a".repeat(64),
    ["check"],
    async (dir, _image, argv) => {
      root = dir;
      assert.deepEqual(argv, ["check", "7"]);
      assert.equal(readFileSync(join(dir, "candidate"), "utf8"), "attempt");
      throw new RegressionObserved();
    },
  );
  assert.equal(await verify(7, "attempt"), false);
  assert.equal(existsSync(root), false);
});

test("grade distinct causes separately from duplicates and unmapped findings", () => {
  const result = gradeFindings([1, 2], [1, 1, 2, false]);
  assert.deepEqual(result, { confirmed: 2, missed: 0, duplicates: 1, unmatched: 1 });
  assert.throws(() => gradeFindings([1, 2], [3]));
  assert.throws(() => gradeFindings([1, 1], []));
});
test("reject overlapping task families before inference", async (t) => {
  const { plan, operator } = fixture(t);
  const mixed = { ...plan, tasks: plan.tasks.map((task) => ({ ...task, family: "increment" })) };
  let calls = 0;
  await assert.rejects(
    practice(mixed, {
      ...operator,
      approvedPlanDigest: digest(mixed),
      baseline: async () => {
        calls++;
        throw Error();
      },
    }),
  );
  assert.equal(calls, 0);
});
