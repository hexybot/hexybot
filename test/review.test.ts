import assert from "node:assert/strict";
import { test } from "node:test";
import { snapshot } from "../src/core.ts";
import { chat, review } from "../src/review.ts";

const input = snapshot([
  { path: "src/t.ts", patch: "@@ -0,0 +1 @@\n+hello" },
  { path: ".env", patch: "@@ -0,0 +1 @@\n+private" },
]);
test("review sends only allowed context and rejects refusals and malformed findings", async () => {
  assert.deepEqual(
    await review(input, async (_system, data) => {
      assert.doesNotMatch(data, /private|\.env/);
      assert.match(data, /hello/);
      return '{"findings":[]}';
    }),
    [],
  );
  for (const text of ["refusal", "{}", '{"findings":[1]}'])
    await assert.rejects(review(input, async () => text));
  await assert.rejects(
    review(snapshot([]), async () => {
      throw Error("should never call");
    }),
    /nothing to review/i,
  );
});
test("Command Code requests use fixed origin, timeout and session id, fail on truncation and denial", async () => {
  const route = { provider: "command-code" as const, model: "deepseek/deepseek-v4-flash" };
  const engine = chat(route, "synthetic", async (url, init) => {
    assert.equal(url, "https://api.commandcode.ai/provider/v1/chat/completions");
    assert.ok(new Headers(init?.headers).get("CommandCode-Session-Id"));
    assert.ok(init?.signal);
    assert.equal(init?.redirect, "error");
    return Response.json({
      choices: [{ message: { content: '{"findings":[]}' }, finish_reason: "stop" }],
    });
  });
  assert.deepEqual(await review(input, engine), []);
  for (const response of [
    new Response("sensitive", { status: 403 }),
    Response.json({ choices: [{ message: { content: "{}" }, finish_reason: "length" }] }),
  ]) {
    await assert.rejects(
      review(
        input,
        chat(route, "fake", async () => response),
      ),
      /provider/i,
    );
  }
});

test("OpenAI sends bounded JSON requests and does not leak provider errors", async () => {
  const engine = chat(
    { provider: "openai", model: "gpt-5-mini" },
    "synthetic",
    async (url, init) => {
      assert.equal(url, "https://api.openai.com/v1/chat/completions");
      assert.ok(!new Headers(init?.headers).has("CommandCode-Session-Id"));
      const body = JSON.parse(String(init?.body));
      assert.equal(body.store, false);
      assert.equal(body.max_completion_tokens, 4096);
      assert.deepEqual(body.response_format, { type: "json_object" });
      return Response.json({
        choices: [{ message: { content: '{"findings":[]}' }, finish_reason: "stop" }],
      });
    },
  );
  assert.deepEqual(await review(input, engine), []);
  const denied = chat({ provider: "openai", model: "sample" }, "synthetic", async () => {
    throw Error("private provider error");
  });
  await assert.rejects(
    review(input, denied),
    (err: Error) => !err.message.includes("private provider error"),
  );
});

test("chat preserves provider timeouts without forwarding transport details", async () => {
  const engine = chat({ provider: "openai", model: "sample" }, "synthetic", async () => {
    throw new DOMException("private transport details", "TimeoutError");
  });
  await assert.rejects(engine("Review", "{}", new AbortController().signal), {
    name: "TimeoutError",
    message: "Provider request timed out.",
  });
});

test("hosted provider retries one temporary server failure and respects the original signal", async () => {
  const { retryReviewRequest } = await import("../src/review.ts");
  const { checkTransientStatus } = await import("../src/transient.ts");
  const deadline = new AbortController();
  let calls = 0;
  const result = await retryReviewRequest(
    async (_system, _data, signal) => {
      assert.equal(signal, deadline.signal);
      if (++calls === 1) checkTransientStatus(503);
      return "ok";
    },
    () => Promise.resolve(),
  )("", "", deadline.signal);
  assert.equal(result, "ok");
  assert.equal(calls, 2);
  await assert.rejects(
    retryReviewRequest(
      async () => {
        calls++;
        checkTransientStatus(429);
        return "unexpected";
      },
      () => Promise.resolve(),
    )("", "", deadline.signal),
  );
  assert.equal(calls, 3);
});

test("only hosted Command Code DeepSeek V4.1 Flash requests extra output space and disables thinking", async () => {
  const model = "deepseek/deepseek-v4.1-flash";
  for (const [name, scope, expected] of [
    [model, "hosted-review", 8192],
    [model, undefined, 4096],
    ["other", "hosted-review", 4096],
  ] as const) {
    let body: { max_tokens?: number; thinking?: unknown; reasoning_effort?: unknown } = {};
    const engine = chat(
      { provider: "command-code", model: name },
      "synthetic",
      async (_, init) => {
        body = JSON.parse(String(init?.body));
        return Response.json({
          choices: [{ message: { content: '{"findings":[]}' }, finish_reason: "stop" }],
        });
      },
      undefined,
      {},
      scope,
    );
    await review(input, engine);
    assert.equal(body.max_tokens, expected);
    assert.equal(body.reasoning_effort, expected === 8192 ? "off" : undefined);
    assert.equal(body.thinking, undefined);
  }
});

test("hosted Flash batches request non-thinking output within the four-call budget", async () => {
  const { reviewBatches } = await import("../src/review-batches.ts");
  const route = { provider: "command-code" as const, model: "deepseek/deepseek-v4.1-flash" };
  const large = snapshot(
    ["a", "b", "c", "d"].map((path) => ({ path, patch: `@@ -0,0 +1 @@\n+${"a".repeat(7000)}` })),
  );
  let calls = 0;
  const engine = chat(
    route,
    "synthetic",
    async (_, init) => {
      calls++;
      const request = JSON.parse(String(init?.body));
      // Simulate a model that exhausts the output budget before returning its JSON.
      const complete = request.reasoning_effort === "off";
      return Response.json({
        choices: [
          {
            finish_reason: complete ? "stop" : "length",
            message: { content: complete ? '{"findings":[]}' : "" },
          },
        ],
      });
    },
    undefined,
    {},
    "hosted-review",
  );
  const result = await reviewBatches(large, engine, 4, undefined, undefined, route);
  assert.equal(calls, 4);
  assert.deepEqual(result, { findings: [], gaps: ["batched-review"] });
});

test("direct reviews challenge their own findings and preserve uncertainty", async () => {
  await review(
    input,
    async (system) => {
      assert.match(system, /candid senior engineer/);
      assert.match(system, /try to disprove/i);
      assert.match(system, /Distinguish observations from uncertainty/);
      return '{"findings":[]}';
    },
    "direct",
  );
});

test("provider diagnostics preserve refusal blocking and distinguish response failures", async () => {
  const { checkCompletion, responseOutcome, OutputLimitError, ReviewBlocked } = await import(
    "../src/review-errors.ts"
  );
  assert.throws(
    () => checkCompletion("error", "incomplete.content_filter"),
    (e) => e instanceof ReviewBlocked && e.kind === "refused" && e.diagnostic === "filtered",
  );
  assert.throws(
    () => checkCompletion("content_filter"),
    (e) => e instanceof ReviewBlocked && e.kind === "refused" && e.diagnostic === "filtered",
  );
  assert.equal(responseOutcome('"plain string"'), "ok");
  assert.throws(() => checkCompletion("length"), OutputLimitError);
  assert.equal(responseOutcome('{"refusal":true}'), "refused");
  assert.equal(responseOutcome('{"findings":[]}'), "ok");
  assert.equal(responseOutcome("bad response"), "invalid-json");
});
