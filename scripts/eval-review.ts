import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { ContextGap } from "../src/findings.ts";
import { perspectives } from "../src/perspectives.ts";
import { chat, type Engine, evidenceRubric, review, route } from "../src/review.ts";
import { reconcile, verifyCandidates } from "../src/verification.ts";
import { cases, improves, score } from "./review-cases.ts";

const [mode, variant, provider, model] = process.argv.slice(2);
if (mode === "compare" && variant && provider) {
  const load = (path: string) => JSON.parse(readFileSync(path, "utf8"));
  const before = load(variant),
    after = load(provider);
  console.log(
    JSON.stringify(
      { before: score(before), after: score(after), recommended: improves(before, after) },
      null,
      2,
    ),
  );
} else if (mode === "score" && variant) {
  console.log(JSON.stringify(score(JSON.parse(readFileSync(variant, "utf8"))), null, 2));
} else {
  const live = mode === "live";
  assert(mode === undefined || mode === "offline" || live);
  assert(
    !live ||
      (provider &&
        model &&
        ["baseline", "evidence", "candidate", "verified", ...Object.keys(perspectives)].includes(
          variant ?? "",
        )),
  );
  const focus =
    variant === "baseline" || variant === "evidence"
      ? ""
      : Object.entries(perspectives).find(([name]) => name === variant)?.[1];
  const fake: Engine = async () => '{"findings":[]}';
  const usage: { input: number; output: number }[] = [];
  function record(input: number, output: number) {
    usage.push({ input, output });
  }
  const engine = !live
    ? fake
    : provider === "codex" && model
      ? (await import("../src/codex.ts")).codex(model, undefined, undefined, record)
      : chat(
          route(provider ?? "", model),
          process.env.HEXYBOT_EVAL_KEY ?? "",
          fetch,
          (_, input, output) => record(input, output),
        );
  const rows = [];
  let inputBytes = 0;
  let fixtureCalls = 0;
  for (const { id, input, causes, distractor, ordered } of cases) {
    usage.length = 0;
    const start = performance.now();
    let gaps: ContextGap[] = [];
    const findings = await review(
      input,
      (system, data, signal) => {
        assert(system.includes(evidenceRubric));
        const prompt = variant === "baseline" ? system.replace(evidenceRubric, "") : system;
        inputBytes += Buffer.byteLength(prompt) + Buffer.byteLength(data);
        fixtureCalls++;
        return engine(prompt, data, signal);
      },
      undefined,
      focus,
      (reported) => {
        gaps = reported;
      },
    );
    const decisions =
      variant === "verified" ? await verifyCandidates(input, [findings], engine) : undefined;
    const visible = decisions ? reconcile(input, [findings], decisions).kept[0] : findings;
    assert(visible);
    rows.push({
      id,
      ...(live ? { provider, model, variant, usage: [...usage] } : {}),
      ms: Math.round(performance.now() - start),
      files: input.files,
      feedback: input.feedback,
      gaps,
      costMicros: live ? null : 0,
      findings: visible,
      grades: visible.map(() => null),
      ...(decisions ? { candidates: findings, decisions } : {}),
      causes,
      distractor,
      ordered,
    });
  }
  console.log(
    JSON.stringify(
      live
        ? rows
        : {
            providerCalls: 0,
            fixtures: rows.length,
            fixtureCalls,
            inputBytes,
            emptyReviewer: score(rows),
          },
      null,
      2,
    ),
  );
}
