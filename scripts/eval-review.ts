import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { chat, type Engine, evidenceRubric, review, route } from "../src/review.ts";
import { reconcile, verifyCandidates } from "../src/verification.ts";
import { cases, score } from "./review-cases.ts";

const [mode, variant, provider, model] = process.argv.slice(2);
if (mode === "score" && variant) {
  console.log(JSON.stringify(score(JSON.parse(readFileSync(variant, "utf8"))), null, 2));
} else {
  const live = mode === "live";
  assert(mode === undefined || live);
  assert(
    !live || (provider && model && ["baseline", "candidate", "verified"].includes(variant ?? "")),
  );
  const fake: Engine = async () => '{"findings":[]}';
  const engine = live
    ? chat(route(provider ?? "", model), process.env.HEXYBOT_EVAL_KEY ?? "")
    : fake;
  const rows = [];
  for (const { id, input, causes } of cases) {
    const start = performance.now();
    const findings = await review(input, (system, data, signal) => {
      assert(system.includes(evidenceRubric));
      return engine(
        variant === "baseline" ? system.replace(evidenceRubric, "") : system,
        data,
        signal,
      );
    });
    const decisions =
      variant === "verified" ? await verifyCandidates(input, [findings], engine) : undefined;
    const visible = decisions ? reconcile(input, [findings], decisions).kept[0] : findings;
    assert(visible);
    rows.push({
      id,
      ms: Math.round(performance.now() - start),
      files: input.files,
      costMicros: live ? null : 0,
      findings: visible,
      grades: visible.map(() => null),
      ...(decisions ? { candidates: findings, decisions } : {}),
      causes,
    });
  }
  console.log(
    JSON.stringify(
      live ? rows : { providerCalls: 0, fixtures: rows.length, emptyReviewer: score(rows) },
      null,
      2,
    ),
  );
}
