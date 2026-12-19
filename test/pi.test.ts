import assert from "node:assert/strict";
import { test } from "node:test";
import { piCatalog } from "../src/pi.ts";
import { chat, route } from "../src/review.ts";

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
  const model = piCatalog("openrouter").find((id) => id.startsWith("openai/") && /gpt-5/.test(id));
  assert.ok(model);
  const original = globalThis.fetch;
  let requests = 0;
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
      `${chunk({ role: "assistant", content: '{"findings":[]}' }, null) + chunk({}, "stop")}data: [DONE]\n\n`,
      { headers: { "Content-Type": "text/event-stream" } },
    );
  };
  try {
    const result = await chat(route("pi/openrouter", model), "fixture-pi-key")(
      "Review",
      "{}",
      AbortSignal.timeout(4000),
    );
    assert.equal(result, '{"findings":[]}');
    assert.equal(requests, 1);
  } finally {
    globalThis.fetch = original;
  }
});

test("Pi reports a deadline even when the SDK returns an aborted response", async () => {
  const model = piCatalog("openrouter").find((id) => id.startsWith("openai/") && /gpt-5/.test(id));
  assert.ok(model);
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
