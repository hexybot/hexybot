import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { intelligence } from "../src/intelligence.ts";
import { guided, learn } from "../src/learning.ts";

test("history uses earlier changes only, honors scope, and replays against the next commit", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "repo-memory-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: dir, encoding: "utf8" }).trim();
  git("init", "-q");
  const paths = ["dashboard.ts", "automation.test.ts", "other.test.ts", "guide.md"];
  for (let i = 0; i < 4; i++) {
    for (const p of [
      ...(i ? paths.filter((p) => p !== "other.test.ts") : paths),
      "private.test.ts",
    ])
      writeFileSync(join(dir, p), String(i));
    git("add", ".");
    git("-c", "user.name=Fixture", "-c", "user.email=a@example.org", "commit", "-qm", "change");
  }
  const config = { head: git("rev-parse", "HEAD"), paths, targets: ["dashboard.ts"] };
  const report = intelligence(dir, config);
  assert.equal(report.tests[0]?.path, "automation.test.ts");
  assert.equal(report.related[0]?.path, "guide.md");
  assert.equal(report.replay.trials, 3);
  assert.doesNotMatch(JSON.stringify(report), /private/);
  assert.throws(() => intelligence(dir, { ...config, head: "HEAD" }));
  assert.throws(() => intelligence(dir, { ...config, paths: [...paths, ".env"] }));
  assert.throws(() => intelligence(dir, { ...config, targets: ["private.test.ts"] }));
});
test("missed issues generate positive fixed checks and preserve conflicting votes", async () => {
  const rows = [1, 2, 3].map((pr) => ({
    ownerId: 1,
    repoId: 2,
    pr,
    at: Date.now(),
    topic: "migration",
    outcome: "missed",
  }));
  const profile = learn(rows, 1, 2);
  assert.equal(profile.rules[0]?.confirmed, true);
  let text = "";
  await guided(
    async (s) => {
      text = s;
      return "ok";
    },
    profile,
    1,
    2,
  )("base", "[]", AbortSignal.timeout(100));
  assert.match(text, /migration/);
  assert.throws(() => learn([...rows, { ...rows[0], outcome: "confirmed" }], 1, 2));
});

test("compare scoped variants across independent tasks without rewarding misses or expired evidence", async () => {
  const { compareStrategies } = await import("../src/strategies.ts");
  const score = {
    verified: true,
    missed: 0,
    falsePositives: 0,
    interventions: 1,
    costMicros: 20,
    elapsedMs: 100,
    confirmed: 1,
  };
  const rows = Array.from({ length: 5 }, (_, i) => ({
    ownerId: 1,
    repoId: 2,
    task: i + 1,
    at: Date.now(),
    baseline: score,
    candidate: { ...score, interventions: 0 },
  }));
  const trial = { kind: "specialist", rows };
  assert.equal(compareStrategies(trial, 1, 2).recommend, true);
  assert.equal(compareStrategies({ ...trial, rows: rows.slice(1) }, 1, 2).recommend, false);
  assert.throws(() => compareStrategies({ ...trial, rows: [...rows, rows[0]] }, 1, 2));
  assert.throws(() => compareStrategies(trial, 1, 3));
  assert.ok(rows[0]);
  rows[0].candidate.missed = 1;
  assert.equal(compareStrategies(trial, 1, 2).recommend, false);
  rows[0].at = 1;
  assert.equal(compareStrategies(trial, 1, 2).samples, 4);
});

test("portable skill proposals share fixed guidance without observations or identifiers", async () => {
  const { proposeSkills } = await import("../src/strategies.ts");
  const feedback = [71, 72, 73].map((pr) => ({
    pr,
    ownerId: 81,
    repoId: 99,
    topic: "retries",
    outcome: "missed",
    at: Date.now(),
  }));
  const skills = proposeSkills(feedback, 81, 99);
  assert.equal(skills.length, 1);
  assert.match(skills[0]?.body ?? "", /duplicate side effects/);
  assert.doesNotMatch(JSON.stringify(skills), /ownerId|repoId|71|72|73|81|99/);
  assert.throws(() => proposeSkills(feedback, 81, 98));
  assert.deepEqual(proposeSkills(feedback.slice(1), 81, 99), []);
});
