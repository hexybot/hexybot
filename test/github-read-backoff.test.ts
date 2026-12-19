import assert from "node:assert/strict";
import { test } from "node:test";
import { GitHubStatusError, Rest } from "../src/github/rest.ts";
import { TransientRequestError } from "../src/transient.ts";

test("GitHub read errors release responses and preserve the service retry deadline", async (t) => {
  const now = 1_800_000_000_000;
  t.mock.method(Date, "now", () => now);
  const cases: { status: number; headers: Record<string, string>; retryAt?: number }[] = [
    { status: 429, headers: { "Retry-After": "90" }, retryAt: now + 90_000 },
    { status: 429, headers: {}, retryAt: now + 60_000 },
    {
      status: 403,
      headers: { "X-RateLimit-Remaining": "0", "X-RateLimit-Reset": String(now / 1000 + 120) },
      retryAt: now + 120_000,
    },
    { status: 403, headers: {}, retryAt: undefined },
  ];
  for (const { status, headers, retryAt } of cases) {
    let calls = 0;
    let cancelled = false;
    const api = new Rest("fixture", async () => {
      calls++;
      return new Response(
        new ReadableStream({
          cancel: () => {
            cancelled = true;
          },
        }),
        { status, headers },
      );
    });
    await assert.rejects(api.json("/user"), (error) => {
      if (retryAt === undefined) return error instanceof GitHubStatusError && error.status === 403;
      return error instanceof TransientRequestError && error.retryAt === retryAt;
    });
    assert.equal(calls, 1);
    assert.equal(cancelled, true);
  }
});

test("GitHub POST failures are left to write reconciliation", async () => {
  let calls = 0;
  const api = new Rest("fixture", async () => {
    calls++;
    return new Response(null, { status: 429, headers: { "Retry-After": "90" } });
  });
  await assert.rejects(api.json("/repos/example/repo/issues/1/comments", { body: "fixture" }), {
    message: "GitHub comment POST returned HTTP 429.",
  });
  assert.equal(calls, 1);
});
