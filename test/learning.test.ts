import assert from "node:assert/strict";
import { test } from "node:test";
import { guided, learn } from "../src/learning.ts";

const now = Date.UTC(2026, 11, 19);
const item = {
  ownerId: 12,
  repoId: 42,
  topic: "retries",
  outcome: "confirmed",
  at: now - 1000,
  pr: 1,
};
const samples = [item, { ...item, pr: 2 }, { ...item, pr: 3 }];
test("learning requires three distinct recent PRs in one repository", () => {
  assert.deepEqual(learn([item, item, item], 12, 42, now).rules, []);
  assert.deepEqual(
    learn([...samples.slice(0, 2), { ...item, pr: 3, at: now - 91 * 86400000 }], 12, 42, now).rules,
    [],
  );
  assert.throws(() => learn(samples, 12, 43, now));
  assert.throws(() => learn(samples, 13, 42, now));
  assert.throws(() => learn([{ ...item, body: "untrusted" }], 12, 42, now));
  assert.throws(() => learn([{ ...item, topic: "constructor" }], 12, 42, now));
  assert.throws(() => learn([item, { ...item, outcome: "dismissed" }], 12, 42, now));
});
test("only fixed guidance reaches the engine and rules expire with evidence", async () => {
  const profile = learn(samples, 12, 42, now);
  assert.equal(profile.rules.length, 1);
  let sent = "";
  const engine = async (s: string) => {
    sent = s;
    return "ok";
  };
  await guided(engine, profile, 12, 42, now)("base", "[]", AbortSignal.timeout(100));
  assert.match(sent, /duplicate side effects/);
  assert.throws(() => guided(engine, profile, 12, 43, now));
  assert.throws(() =>
    guided(engine, { ...profile, rules: [{ topic: "custom", expires: now + 10 }] }, 12, 42, now),
  );
  await guided(
    engine,
    profile,
    12,
    42,
    now + 90 * 86400000,
  )("base", "[]", AbortSignal.timeout(100));
  assert.equal(sent, "base");
});
test("compare matched held-out PRs without leaking training observations", async () => {
  const { evaluateLearning } = await import("../src/learning.ts");
  const run = { findings: 3, falsePositives: 1, duplicates: 1, accepted: 1, costMicros: 100 };
  const row = {
    ownerId: 12,
    repoId: 42,
    pr: 4,
    baseline: run,
    guided: { ...run, accepted: 2, duplicates: 0 },
  };
  const evaluate = (rows: unknown[]) =>
    evaluateLearning({ training: samples, holdout: rows }, 12, 42, now);
  assert.equal(evaluate([row]).guided.accepted, 2);
  for (const rows of [
    [row, row],
    [{ ...row, pr: 1 }],
    [{ ...row, repoId: 2 }],
    [{ ...row, guided: { ...run, accepted: 10 } }],
  ])
    assert.throws(() => evaluate(rows));
});
