import assert from "node:assert/strict";
import { test } from "node:test";
import { modelUsage } from "../src/model-usage.ts";
import { piCatalog } from "../src/pi.ts";
import {
  chat,
  OutputLimitError,
  retryReviewRequest,
  reviewFailureMessage,
  route,
} from "../src/review.ts";

test("lists static API-key routes and rejects unknown or ambient-auth routes", async () => {
  const matches = piCatalog("anthropic");
  assert.ok(matches.length);
  const model = matches[0];
  assert.ok(model);
  assert.deepEqual(route("pi/anthropic", model), { provider: "pi/anthropic", model });
  assert.throws(() => route("pi/anthropic"));
  assert.throws(() => route("pi/openai-codex", "gpt-5"));
  await assert.rejects(
    chat(route("pi/anthropic", "unknown-model-fixture"), "synthetic")(
      "review",
      "{}",
      AbortSignal.timeout(1000),
    ),
    /catalog/,
  );
});

test("Pi routes an explicit key to the selected provider with tools omitted", async () => {
  const { model } = piFixture();
  const original = globalThis.fetch;
  let requests = 0;
  const usage: unknown[] = [];
  globalThis.fetch = async (input, init) => {
    requests++;
    const request = new Request(input, init);
    assert.equal(new URL(request.url).hostname, "openrouter.ai");
    assert.equal(request.headers.get("authorization"), "Bearer fixture-pi-key");
    const body = (await request.json()) as Record<string, unknown>;
    assert.equal(body.model, model);
    assert.equal(body.tools, undefined);
    const chunk = (delta: object, finish_reason: string | null) =>
      `data: ${JSON.stringify({ id: "fixture", object: "chat.completion.chunk", created: 1, model, choices: [{ index: 0, delta, finish_reason }] })}\n\n`;
    return new Response(
      `${chunk({ role: "assistant", content: '{"findings":[]}' }, null) + chunk({}, "stop")}data: ${JSON.stringify({ id: "fixture", object: "chat.completion.chunk", created: 1, model, choices: [], usage: { prompt_tokens: 15, completion_tokens: 4, total_tokens: 19, prompt_tokens_details: { cached_tokens: 5 } } })}\n\ndata: [DONE]\n\n`,
      { headers: { "Content-Type": "text/event-stream" } },
    );
  };
  try {
    const result = await modelUsage.run(
      (sample) => usage.push(sample),
      () =>
        chat(route("pi/openrouter", model), "fixture-pi-key")(
          "Review",
          "{}",
          AbortSignal.timeout(4000),
        ),
    );
    assert.equal(usage.length, 1);
    assert.deepEqual(
      Object.fromEntries(
        Object.entries(usage[0] as object).filter(([key]) => key !== "estimatedCostUsd"),
      ),
      { input: 10, cacheRead: 5, cacheWrite: 0, output: 4 },
    );
    assert.equal(result, '{"findings":[]}');
    assert.equal(requests, 1);
  } finally {
    globalThis.fetch = original;
  }
});

test("Pi reports a deadline even when the SDK returns an aborted response", async () => {
  const { model } = piFixture();
  const controller = new AbortController();
  const engine = chat(route("pi/openrouter", model), "fixture-pi-key", async () => {
    controller.abort(new DOMException("private timeout details", "TimeoutError"));
    throw controller.signal.reason;
  });
  await assert.rejects(engine("Review", "{}", controller.signal), {
    name: "TimeoutError",
    message: "Pi model request timed out.",
  });
});

test("Pi reads a scoped tool and reserves a second turn", async () => {
  const { activeTools, ToolGateway } = await import("../src/agent-tools.ts");
  const { model } = piFixture();
  let failContinuation = false;
  let count = 0,
    reserved = 0;
  const engine = chat(route("pi/openrouter", model), "fixture", async (input, init) => {
    const body = await new Request(input, init).json();
    assert.equal(body.tools.length, 3);
    if (count++) assert.equal(body.messages.at(-1).content, "approved");
    if (count === 2 && failContinuation) return new Response("private", { status: 503 });
    const chunk = (delta: object, finish_reason: string | null) =>
      "data: " +
      JSON.stringify({
        id: "fixture",
        object: "chat.completion.chunk",
        created: 1,
        model,
        choices: [{ index: 0, delta, finish_reason }],
      }) +
      "\n\n";
    const first = count === 1;
    return new Response(
      chunk(
        first
          ? {
              role: "assistant",
              tool_calls: [
                {
                  index: 0,
                  id: "call_1",
                  type: "function",
                  function: { name: "call_tool", arguments: JSON.stringify({ name: "docs" }) },
                },
              ],
            }
          : { role: "assistant", content: "done" },
        null,
      ) +
        chunk({}, first ? "tool_calls" : "stop") +
        "data: [DONE]\n\n",
      { headers: { "Content-Type": "text/event-stream" } },
    );
  });
  assert.equal(
    await activeTools.run(new ToolGateway(new Map([["docs", "approved"]])), () =>
      engine("check", "{}", AbortSignal.timeout(5000), async () => {
        reserved++;
      }),
    ),
    "done",
  );
  assert.equal(reserved, 1);
  assert.equal(count, 2);

  failContinuation = true;
  count = reserved = 0;
  const hosted = retryReviewRequest(engine, async () => assert.fail("must not replay tool calls"));
  await assert.rejects(
    activeTools.run(new ToolGateway(new Map([["docs", "approved"]])), () =>
      hosted("check", "{}", AbortSignal.timeout(5000), async () => {
        reserved++;
      }),
    ),
    /HTTP 503/,
  );
  assert.equal(reserved, 1);
  assert.equal(count, 2);
});

function piFixture() {
  const model = piCatalog("openrouter").find((id) => id.startsWith("openai/") && /gpt-5/.test(id));
  assert.ok(model);
  return route("pi/openrouter", model);
}

function completion(content: string, finish_reason: string) {
  const chunk = {
    id: "fixture",
    object: "chat.completion.chunk",
    created: 1,
    model: "fixture",
    choices: [{ index: 0, delta: { role: "assistant", content }, finish_reason }],
  };
  return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, {
    headers: { "Content-Type": "text/event-stream" },
  });
}

test("Pi discards even valid-looking truncated JSON and retries only with batch budget", async () => {
  const { snapshot } = await import("../src/core.ts");
  const { reviewBatches } = await import("../src/review-batches.ts");
  const input = snapshot([{ path: "a.ts", patch: "@@ -0,0 +1 @@\n+hello" }]);
  for (const budget of [1, 2]) {
    let calls = 0;
    const engine = chat(piFixture(), "fixture", async () =>
      completion('{"findings":[]}', ++calls === 1 ? "length" : "stop"),
    );
    const warnings: unknown[] = [];
    const result = reviewBatches(input, engine, budget, undefined, (error) => warnings.push(error));
    if (budget === 1) await assert.rejects(result, /No bounded review batches/);
    else assert.deepEqual((await result).gaps, ["batched-review"]);
    assert.equal(warnings.length, 1);
    assert.ok(warnings[0] instanceof OutputLimitError);
    assert.equal(calls, budget);
  }
});

test("hosted Pi uses HTTP status for a single bounded retry and ignores provider error text", async () => {
  for (const status of [408, 500, 502, 503, 504, 429, 401, 403, 400]) {
    const transient = status === 408 || status >= 500;
    let calls = 0;
    const signal = AbortSignal.timeout(4000);
    const engine = retryReviewRequest(
      chat(piFixture(), "fixture", async () => {
        if (++calls === 1)
          return Response.json({ error: { message: "private HTTP 503" } }, { status });
        return completion("done", "stop");
      }),
      async (deadline) => {
        assert.equal(deadline, signal);
      },
    );
    const answer = engine("Review", "{}", signal);
    if (transient) assert.equal(await answer, "done");
    else
      await assert.rejects(answer, (error) => {
        assert.match(reviewFailureMessage(error), new RegExp(`HTTP ${status}\\.`));
        assert.doesNotMatch(String(error), /private/);
        return true;
      });
    assert.equal(calls, transient ? 2 : 1);
  }
});

test("Pi cancels rejected response bodies and stops after two failed requests", async () => {
  const model = piCatalog("anthropic")[0];
  assert.ok(model);
  let cancellations = 0;
  const engine = retryReviewRequest(
    chat(
      route("pi/anthropic", model),
      "fixture",
      async () =>
        new Response(
          new ReadableStream({
            cancel() {
              cancellations++;
            },
          }),
          { status: 503 },
        ),
    ),
    async () => {},
  );
  await assert.rejects(engine("review", "{}", AbortSignal.timeout(4000)), /HTTP 503/);
  assert.equal(cancellations, 2);
});
