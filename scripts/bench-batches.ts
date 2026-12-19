import { snapshot } from "../src/core.ts";
import { type Engine, review } from "../src/review.ts";
import { reviewBatches } from "../src/review-batches.ts";

// The fake reviewer recognizes one exact marker. Measure transport, not model accuracy.
export async function probe(offset: number, limit: number) {
  const marker = "if (count = 0) run();";
  const input = snapshot(
    Array.from({ length: 30 }, (_, i) => {
      const index = (i + offset) % 30;
      const rows = Array.from(
        { length: 25 },
        (_, n) =>
          `-export const flag${n} = 0;\n+${index % 10 === 4 && n === 12 ? marker : `export const flag${n} = ${n + 1};`}`,
      );
      return { path: `src/feature-${index}.ts`, patch: "@@ -1,25 +1,25 @@\n" + rows.join("\n") };
    }),
  );
  const lines = new Set<string>();
  let calls = 0;
  const engine: Engine = async (_, data) => {
    calls++;
    const files: typeof input.files = JSON.parse(data);
    const findings = [];
    for (const file of files) {
      for (const line of file.lines) lines.add(`${file.path}:${line}`);
      if (file.patch.includes("+" + marker))
        findings.push({
          path: file.path,
          line: 13,
          severity: "medium",
          title: "Assignment in condition",
          evidence: marker,
          suggestion: "Compare the count.",
        });
    }
    return JSON.stringify({ findings });
  };
  const { findings, gaps } = limit
    ? await reviewBatches(input, engine, limit)
    : { findings: await review(input, engine), gaps: [] as string[] };
  const hits = new Set(findings.map((f) => f.path)).size;
  return {
    offset,
    limit,
    calls,
    lines: lines.size,
    hits,
    duplicates: findings.length - hits,
    partial: gaps.includes("missing-batch"),
  };
}
if (import.meta.main) {
  const runs = [];
  for (const offset of [0, 7, 19])
    for (const limit of [0, 2, 4]) runs.push(await probe(offset, limit));
  console.log(JSON.stringify({ providerCalls: 0, providerCost: 0, runs }));
}
