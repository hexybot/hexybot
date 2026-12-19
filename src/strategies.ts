import { object, requireValue as ok, positiveId } from "./github/rest.ts";

import { skillText } from "./knowledge/policy.ts";
import { learn, topics } from "./learning.ts";

export function proposeSkills(input: unknown, ownerId: number, repoId: number) {
  return learn(input, ownerId, repoId).rules.map((rule) =>
    skillText(
      "review-" + rule.topic,
      "Review " + rule.topic + " concerns",
      rule.confirmed
        ? topics[rule.topic]
        : "Trace the triggering path and check existing guards before reporting " +
            rule.topic +
            " concerns. Report all supported regressions.",
    ),
  );
}

const metrics = [
  "missed",
  "falsePositives",
  "interventions",
  "costMicros",
  "elapsedMs",
  "confirmed",
] as const;
function totals() {
  return {
    verified: 0,
    missed: 0,
    falsePositives: 0,
    interventions: 0,
    costMicros: 0,
    elapsedMs: 0,
    confirmed: 0,
  };
}
function add(raw: unknown, sum: ReturnType<typeof totals>) {
  const input = object(raw),
    score = totals();
  ok(Object.keys(input).length === metrics.length + 1 && typeof input.verified === "boolean");
  score.verified = Number(input.verified);
  sum.verified += score.verified;
  for (const key of metrics) {
    const n = input[key];
    ok(
      typeof n === "number" &&
        Number.isSafeInteger(n) &&
        n >= 0 &&
        Number.isSafeInteger(sum[key] + n),
    );
    score[key] = n;
    sum[key] += n;
  }
  return score;
}

// A paired comparison can advise an operator, never activate a route.
export function compareStrategies(
  input: unknown,
  ownerId: number,
  repoId: number,
  now = Date.now(),
) {
  const trial = object(input),
    { kind, rows } = trial;
  ok(
    positiveId(ownerId) &&
      positiveId(repoId) &&
      Object.keys(trial).length === 2 &&
      typeof kind === "string" &&
      [
        "model",
        "specialist",
        "context",
        "prompt",
        "repair",
        "tool",
        "escalation",
        "skill",
        "adapter",
      ].includes(kind) &&
      Array.isArray(rows) &&
      rows.length > 0 &&
      rows.length <= 5000,
  );
  const baseline = totals(),
    candidate = totals(),
    seen = new Set<number>();
  let samples = 0,
    regressions = 0;
  for (const raw of rows) {
    const row = object(raw);
    ok(
      Object.keys(row).length === 6 &&
        row.ownerId === ownerId &&
        row.repoId === repoId &&
        positiveId(row.task) &&
        !seen.has(row.task) &&
        positiveId(row.at) &&
        row.at <= now,
    );
    seen.add(row.task);
    if (row.at + 90 * 86400000 <= now) continue;
    samples++;
    const a = add(row.baseline, baseline),
      b = add(row.candidate, candidate);
    if (
      b.verified < a.verified ||
      b.confirmed < a.confirmed ||
      b.missed > a.missed ||
      b.falsePositives > a.falsePositives ||
      b.interventions > a.interventions
    )
      regressions++;
  }
  const improved =
    candidate.verified > baseline.verified ||
    candidate.confirmed > baseline.confirmed ||
    candidate.missed < baseline.missed ||
    candidate.falsePositives < baseline.falsePositives ||
    candidate.interventions < baseline.interventions ||
    candidate.costMicros < baseline.costMicros;
  return {
    ownerId,
    repoId,
    kind,
    samples,
    regressions,
    baseline,
    candidate,
    recommend:
      samples >= 5 &&
      !regressions &&
      improved &&
      candidate.costMicros <= baseline.costMicros &&
      candidate.elapsedMs <= baseline.elapsedMs,
  };
}
