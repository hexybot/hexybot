import assert from "node:assert/strict";
import { test } from "node:test";
import { plan, shadow } from "../src/shadow.ts";

const issue = {
  title: "[Bug] Login fails",
  body: "Yesterday it stopped. Add a passwordless option.",
};
const fake: typeof fetch = async (url, init) => {
  assert.equal(String(url), "https://api.typesafe.ai/v1/systemone");
  assert.equal(init?.redirect, "error");
  const { questions, model, state } = JSON.parse(String(init?.body));
  assert.equal(model, "jev-1.16.0");
  assert.ok(state.title);
  const answers = Object.fromEntries(
    Object.keys(questions).map((id) => [
      id,
      {
        type: "choice",
        choice: id === "candidate0" ? "unlikely" : Object.keys(questions[id].criteria)[0],
        confidence: id === "complexity" ? 0.1 : 0.95,
      },
    ]),
  );
  return Response.json({ answers, usage: { input_tokens: 500, output_tokens: 50 } });
};
test("shadow keeps intake independent and ranks every candidate in one call", async () => {
  const input = { ...issue, candidates: ["unrelated", "login stopped"] };
  const result = await shadow("issue", input, "jev", "fake", fake);
  assert.equal(result.baseline?.label, "enhancement");
  assert.equal(result.answers.complexity, null);
  assert.deepEqual(result.ranking, [1, 0]);
  assert.equal(result.inputTokens, 500);
  assert.ok(!JSON.stringify(result).includes(issue.body));
});
test("reject secrets, unknown fields, oversized batches and injected choices", async () => {
  for (const data of [
    { ...issue, body: "password=abcdef" },
    { ...issue, route: "draft" },
    { ...issue, candidates: Array(21).fill("test") },
  ])
    assert.throws(() => plan("issue", data));
  await assert.rejects(
    shadow("issue", issue, "jev", "fake", async () =>
      Response.json({ answers: { category: { choice: "approve" } } }),
    ),
  );
});
test("Flash and Luna comparisons use bounded JSON with thinking disabled", async () => {
  for (const provider of ["flash", "luna"] as const) {
    const result = await shadow("feedback", issue, provider, "fake", async (url, init) => {
      const payload = JSON.parse(String(init?.body));
      assert.equal(
        new URL(String(url)).hostname,
        provider === "flash" ? "api.deepseek.com" : "api.openai.com",
      );
      assert.equal(
        provider === "flash" ? payload.thinking.type : payload.reasoning_effort,
        provider === "flash" ? "disabled" : "none",
      );
      return Response.json({
        choices: [{ finish_reason: "stop", message: { content: '{"topic":"tests"}' } }],
        usage: { prompt_tokens: 40, completion_tokens: 6 },
      });
    });
    assert.equal(result.answers.topic, "tests");
  }
});
test("malformed confidence and unknown classifications are refused", async () => {
  for (const [choice, confidence] of [
    ["tests", 2],
    ["approve", 1],
  ]) {
    await assert.rejects(
      shadow("feedback", issue, "jev", "fake", async () =>
        Response.json({
          answers: { topic: { choice, confidence, type: "choice" } },
          usage: { input_tokens: 5, output_tokens: 1 },
        }),
      ),
    );
  }
});
