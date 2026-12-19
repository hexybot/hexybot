import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { snapshot } from "../src/core.ts";
import { simulate } from "../src/decision.ts";
import { profileBatch, summary } from "../src/panda.ts";
import { routes } from "../src/router.ts";
import { cases } from "./router-cases.ts";

const config = JSON.parse(
  readFileSync(new URL("../examples/router.json", import.meta.url), "utf8"),
);
const menu = routes(config, "auto");
const results = cases.map(({ task, title, body = "", paths, expected, category }) => {
  const input = paths
    ? snapshot(
        paths.map((path) => ({ path, patch: "@@ -0,0 +1 @@\n+export const enabled = true;" })),
      )
    : { task, input: { title, body } };
  if ("files" in input) assert.equal(input.files.length, paths?.length);
  const data =
    "files" in input ? { task, files: input.files } : { task, title, body, candidates: [] };
  const { ranking, signals } = simulate(menu.plans, "auto", data);
  const chosen = ranking[0];
  assert.ok(chosen);
  return {
    task,
    expected,
    category,
    actual: chosen.kind,
    calls: chosen.calls,
    risk: signals.risk,
    summary: summary(input),
  };
});
function compare(python: string, artifacts: string) {
  const start = performance.now();
  const profiles = profileBatch(
    results.map((r) => r.summary),
    python,
    artifacts,
    true,
  );
  const elapsedMs = Math.round(performance.now() - start);
  const durations = profiles.map((p) => p.ms).sort((a, b) => a - b);
  const lowerMiddle = durations[Math.floor((durations.length - 1) / 2)];
  const upperMiddle = durations[Math.floor(durations.length / 2)];
  assert.ok(lowerMiddle !== undefined && upperMiddle !== undefined);
  const matches = results.filter((r, i) => profiles[i]?.category === r.category);
  const agreements = results.filter((r, i) => profiles[i]?.suggestedKind === r.actual);
  const sensitive = results.filter(
    (r, i) => r.risk === "sensitive" && profiles[i]?.suggestedKind === "solo",
  );
  return {
    categoryMatches: matches.length,
    kindAgreements: agreements.length,
    sensitiveSoloSuggestions: sensitive.length,
    samples: profiles.length,
    medianMs: (lowerMiddle + upperMiddle) / 2,
    p95Ms: durations[Math.ceil(durations.length * 0.95) - 1],
    elapsedMs,
  };
}
const [python, artifacts] = process.argv.slice(2);
assert.ok(process.argv.length === 2 || (process.argv.length === 4 && python && artifacts));
console.log(
  JSON.stringify({
    cases: results.length,
    providerCalls: 0,
    tasks: results.reduce<Record<string, number>>((counts, r) => {
      counts[r.task] = (counts[r.task] ?? 0) + 1;
      return counts;
    }, {}),
    misses: results.filter((r) => r.actual !== r.expected).length,
    workerCalls: results.reduce((s, r) => s + r.calls, 0),
    panda: python && artifacts ? compare(python, artifacts) : undefined,
  }),
);
