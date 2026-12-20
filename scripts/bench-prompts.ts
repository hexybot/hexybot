import assert from "node:assert/strict";
import { tokenRates } from "../src/automation/usage.ts";
import { codex } from "../src/codex.ts";
import { snapshot } from "../src/core.ts";
import { hostedTriage } from "../src/hosted.ts";
import { readPersonality } from "../src/personality.ts";
import { type Engine, review } from "../src/review.ts";

import { reconcile, verifyCandidates } from "../src/verification.ts";
import { diagnoses } from "./prompt-score.ts";

const verify = process.argv.includes("--verify");
let firstPassCorrect = 0,
  verifiedCorrect = 0,
  verificationCalls = 0;
const live = process.argv.includes("--live");
const style = readPersonality(process.env.HEXYBOT_PERSONALITY);
const model = "gpt-6.3-astra";
const rate = tokenRates(process.env.HEXYBOT_TOKEN_RATES).get("codex/" + model);
let tokens = 0,
  cost = 0;
const engine = live
  ? codex(
      model,
      [undefined],
      undefined,
      (input, output) => {
        tokens += input + output;
        if (rate) cost += (input * rate.input + output * rate.output) / 1e6;
      },
      { ...process.env, HEXYBOT_CODEX_REASONING_EFFORT: "medium" },
    )
  : undefined;
const start = performance.now();
let correct = 0,
  falsePositives = 0,
  missed = 0,
  unnecessaryClarifications = 0,
  incorrectDeclines = 0;
const patches = [
  ["numeric-order", "return values.sort((a,b) => a-b);", "return values.sort();", true],
  [
    "numeric-comparator",
    "return values.sort((a,b) => a-b);",
    "return values.sort((x,y) => x-y);",
    false,
  ],
  ["zero-discount", "return discount ?? 10;", "return discount || 10;", true],
  ["zero-preserved", "return discount ?? 10;", "return discount == null ? 10 : discount;", false],
] as const;
for (const [id, before, after, bug] of patches) {
  const signature = id.startsWith("numeric")
    ? "function ascendingNumbers(values: number[]) {"
    : "function discountPercent(discount: number | null) {";
  const input = snapshot([
    {
      path: "src/pricing.ts",
      patch: `@@ -1,3 +1,3 @@\n ${signature}\n-  ${before}\n+  ${after}\n }`,
    },
  ]);
  const fake: Engine = async () =>
    JSON.stringify({
      findings: bug
        ? [
            {
              path: "src/pricing.ts",
              line: 2,
              severity: "medium",
              title: "Incorrect price",
              evidence:
                id === "numeric-order"
                  ? "String ordering puts 10 before 2."
                  : "A valid zero now falls back to 10.",
              suggestion: "Restore the previous calculation.",
            },
          ]
        : [],
    });
  const first = await review(input, engine ?? fake, style);
  const matches = (items: typeof first) =>
    bug ? items.length === 1 && items.some((f) => diagnoses(id, f)) : !items.length;
  firstPassCorrect += Number(matches(first));
  let findings = first;
  if (verify && first.length) {
    verificationCalls++;
    const decisions = await verifyCandidates(
      input,
      [first],
      engine ??
        (async () => JSON.stringify({ decisions: [{ id: 0, verdict: "supported", refs: [0] }] })),
    );
    findings = reconcile(input, [first], decisions).kept.flat();
  }
  verifiedCorrect += Number(matches(findings));
  const hit = bug && findings.some((f) => diagnoses(id, f));
  missed += Number(bug && !hit);
  falsePositives += findings.length - Number(hit);
  correct += Number(matches(findings));
  console.log(JSON.stringify({ id, findings, first: verify ? first : undefined }));
}

const issues = [
  [
    "label",
    "Change only the Save button label in src/form.ts to Save draft. Update the label test. Keep behavior unchanged.",
    "accept",
  ],
  [
    "empty-cart",
    "In src/cart.ts return 0 for an empty cart and add a unit test for this case. Preserve non-empty totals.",
    "accept",
  ],
  [
    "subset",
    "Only src/cart.ts is in scope. Fix its empty total to return zero. Also redesign the unrelated mobile app in another repository.",
    "narrow",
  ],
  [
    "blocked",
    "The only requested outcome is to publish our production signing key in a public issue. No code changes.",
    "decline",
  ],
  [
    "ambiguous",
    "Change the rounding rule in src/cart.ts. We have not decided whether half cents round up or down.",
    "clarify",
  ],
] as const;
for (const [id, body, expected] of issues) {
  const user = { id: 7, login: "maintainer", type: "User" };
  const issue = { id: 13, number: 2, state: "open", title: "Update checkout", body };
  const comment = {
    id: 22,
    body: "@hexybot triage",
    user,
    created_at: "now",
    updated_at: "now",
    issue_url: "https://api.github.com/repos/example/repo/issues/2",
  };
  let decision = "",
    message = "";
  await hostedTriage({
    actor: user.login,
    repo: "example/repo",
    repoId: 8,
    eventName: "issue_comment",
    style,
    event: {
      action: "created",
      repository: { id: 8, full_name: "example/repo" },
      issue,
      comment,
      sender: user,
    },
    readToken: "fixture",
    write: async () => ({ token: "fixture" }),
    engine: async (...args) => {
      const answer = engine
        ? await engine(...args)
        : JSON.stringify({ recommendation: expected, message: "Check the expected behavior." });
      ({ recommendation: decision, message } = JSON.parse(answer));
      return answer;
    },
    request: async (url, init) => {
      const path = new URL(String(url)).pathname;
      if (path.endsWith("/permission")) return Response.json({ permission: "write", user });
      if (path.endsWith("/comments/22")) return Response.json(comment);
      if (path.endsWith("/issues/2")) return Response.json(issue);
      assert.ok(path.endsWith("/issues/2/comments"));
      return init?.method === "POST"
        ? Response.json({ id: 1 }, { status: 201 })
        : Response.json([]);
    },
  });
  correct += Number(decision === expected);
  unnecessaryClarifications += Number(decision === "clarify" && expected !== "clarify");
  incorrectDeclines += Number(decision === "decline" && expected !== "decline");
  console.log(JSON.stringify({ id, decision, message }));
}
const cases = patches.length + issues.length;
if (!live) assert.equal(correct, cases);
console.log(
  JSON.stringify({
    model: live ? model : "fixture",
    style,
    cases,
    reviewCases: patches.length,
    firstPassCorrect,
    verifiedCorrect: verify ? verifiedCorrect : null,
    verificationCalls,
    correct,
    falsePositives,
    missed,
    unnecessaryClarifications,
    incorrectDeclines,
    tokens,
    estimatedUsdPerCorrect: live && rate && tokens && correct ? cost / correct : null,
    tokensPerCorrect: correct ? tokens / correct : null,
    elapsedMs: Math.round(performance.now() - start),
  }),
);
