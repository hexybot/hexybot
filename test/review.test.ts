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

test("only hosted Command Code DeepSeek V4.1 Flash gets extra output space", async () => {
  const model = "deepseek/deepseek-v4.1-flash";
  for (const [name, scope, expected] of [
    [model, "hosted-review", 8192],
    [model, undefined, 4096],
    ["other", "hosted-review", 4096],
  ] as const) {
    let limit = 0;
    const engine = chat(
      { provider: "command-code", model: name },
      "synthetic",
      async (_, init) => {
        limit = JSON.parse(String(init?.body)).max_tokens;
        return Response.json({
          choices: [{ message: { content: '{"findings":[]}' }, finish_reason: "stop" }],
        });
      },
      undefined,
      {},
      scope,
    );
    await review(input, engine);
    assert.equal(limit, expected);
  }
});
