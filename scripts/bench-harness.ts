import { execFileSync } from "node:child_process";

const suites = {
  batches: ["scripts/bench-batches.ts"],
  context: ["scripts/bench-context.ts"],
  routing: ["scripts/bench-router.ts"],
  scanner: ["scripts/eval.ts"],
  reviewBaseline: ["scripts/eval-review.ts", "offline", "baseline"],
  reviewEvidence: ["scripts/eval-review.ts", "offline", "evidence"],
};
const iterations = Number(process.argv[2] ?? "3");
if (!Number.isInteger(iterations) || iterations < 1 || iterations > 20)
  throw Error("Choose 1 to 20 repetitions.");
const runs = Array.from({ length: iterations }, () =>
  Object.fromEntries(
    Object.entries(suites).map(([name, args]) => {
      const result = execFileSync(process.execPath, args, {
        cwd: new URL("../", import.meta.url),
        encoding: "utf8",
        timeout: 60000,
      });
      return [name, JSON.parse(result)];
    }),
  ),
);
console.log(JSON.stringify({ node: process.version, iterations, providerCalls: 0, runs }, null, 2));
