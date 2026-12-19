import { object, requireValue as ok, positiveId } from "./github/rest.ts";
import type { Engine } from "./review.ts";

const lifetime = 90 * 86400000;
export const topics = {
  migration: "Check migration ordering, existing data and compatibility during rollout.",
  contracts: "Check public contracts against consumers and older supported clients.",
  dependencies: "Check dependency changes against supported versions and lockfiles.",
  incidents: "Check previously failing inputs against current error handling and recovery.",
  documentation: "Verify documented examples against changed public behavior.",
  lifecycle: "Check resource cleanup on failure, interruption and cancellation.",
  performance: "Check for unbounded work on realistic inputs and repeated calls.",
  validation: "Trace invalid and missing inputs through existing validation.",
  release: "Check packaged artifacts against changed source and runtime requirements.",
  retries: "Check for duplicate side effects after retries or interrupted writes.",
  isolation: "Check that reads and writes stay within the intended tenant.",
  compatibility: "Check existing callers and supported runtime versions.",
  concurrency: "Check for stale state and competing updates.",
  tests: "Look for missed boundary cases that cause observable failures.",
};
function topic(value: unknown) {
  ok(typeof value === "string" && Object.hasOwn(topics, value));
  return value as keyof typeof topics;
}

// Curated offline observations only. One vote per topic per PR.
export function learn(input: unknown, ownerId: number, repoId: number, now = Date.now()) {
  ok(positiveId(ownerId) && positiveId(repoId) && Array.isArray(input) && input.length <= 5000);
  const groups = new Map<keyof typeof topics, Map<number, { at: number; outcome: string }>>();
  for (const raw of input) {
    const row = object(raw);
    const { at, pr, outcome } = row;
    ok(
      Object.keys(row).length === 6 &&
        row.ownerId === ownerId &&
        row.repoId === repoId &&
        positiveId(at) &&
        at <= now &&
        positiveId(pr) &&
        (outcome === "confirmed" || outcome === "missed" || outcome === "dismissed"),
    );
    const key = topic(row.topic);
    if (at + lifetime <= now) continue;
    const votes = groups.get(key) ?? new Map<number, { at: number; outcome: string }>();
    const old = votes.get(pr);

    ok(!old || (old.outcome === outcome && old.at === at));
    votes.set(pr, { at, outcome });
    groups.set(key, votes);
  }
  const rules = [];
  for (const [key, votes] of groups) {
    const rows = [...votes.values()];
    const count = rows.filter((r) => r.outcome !== "dismissed").length;
    const confirmed = count > rows.length / 2;
    if (count === rows.length - count || Math.max(count, rows.length - count) < 3) continue;
    // Recompile as soon as any contributing observation expires.
    rules.push({ topic: key, confirmed, expires: Math.min(...rows.map((r) => r.at)) + lifetime });
  }
  return { ownerId, repoId, rules };
}

export function guided(
  engine: Engine,
  input: unknown,
  ownerId: number,
  repoId: number,
  now = Date.now(),
): Engine {
  const profile = object(input);
  const { rules } = profile;
  ok(
    positiveId(ownerId) &&
      positiveId(repoId) &&
      profile.ownerId === ownerId &&
      profile.repoId === repoId &&
      Array.isArray(rules) &&
      rules.length <= Object.keys(topics).length,
  );
  const hints: string[] = [];
  const seen = new Set<string>();
  for (const raw of rules) {
    const rule = object(raw);
    const key = topic(rule.topic);
    ok(
      !seen.has(key) &&
        typeof rule.confirmed === "boolean" &&
        positiveId(rule.expires) &&
        rule.expires <= now + lifetime,
    );
    seen.add(key);
    if (rule.expires > now)
      hints.push(
        rule.confirmed
          ? topics[key]
          : `For ${key} concerns, double-check the triggering path against existing guards before reporting.`,
      );
  }
  if (!hints.length) return engine;
  return (system, data, signal, beforeFallback) =>
    engine(
      [system, ...hints, "Keep reporting all supported regressions regardless of category."].join(
        " ",
      ),
      data,
      signal,
      beforeFallback,
    );
}

// Matched outcomes only. No issue text or model-generated instructions.
export function evaluateLearning(
  input: unknown,
  ownerId: number,
  repoId: number,
  now = Date.now(),
) {
  const { training, holdout } = object(input);
  const compiled = learn(training, ownerId, repoId, now);
  ok(
    Array.isArray(training) &&
      Array.isArray(holdout) &&
      holdout.length > 0 &&
      holdout.length <= 5000,
  );
  const seen = new Set(training.map((row) => row.pr));
  const totals = () => ({
    findings: 0,
    accepted: 0,
    falsePositives: 0,
    duplicates: 0,
    costMicros: 0,
  });
  const baseline = totals(),
    guided = totals();
  function add(sum: ReturnType<typeof totals>, raw: unknown) {
    const row = object(raw);
    const keys = Object.keys(sum) as (keyof typeof sum)[];
    ok(Object.keys(row).length === keys.length);
    for (const key of keys) {
      const n = row[key];
      ok(
        typeof n === "number" &&
          Number.isSafeInteger(n) &&
          n >= 0 &&
          Number.isSafeInteger(sum[key] + n),
      );
      sum[key] += n;
    }
    ok(
      Number(row.accepted) + Number(row.falsePositives) <= Number(row.findings) &&
        Number(row.duplicates) <= Number(row.findings),
    );
  }
  for (const raw of holdout) {
    const r = object(raw);
    ok(
      Object.keys(r).length === 5 &&
        r.ownerId === ownerId &&
        r.repoId === repoId &&
        positiveId(r.pr) &&
        !seen.has(r.pr),
    );
    seen.add(r.pr);
    add(baseline, r.baseline);
    add(guided, r.guided);
  }
  return { reviews: holdout.length, reminders: compiled.rules.length, baseline, guided };
}
