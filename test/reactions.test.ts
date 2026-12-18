import assert from "node:assert/strict";
import { test } from "node:test";
import { acknowledge } from "../src/github/reactions.ts";

test("remove only the returned eyes reaction, even on a failed task", async () => {
  const seen: string[] = [];
  const request: typeof fetch = async (url, init) => {
    assert.equal(init?.redirect, "error");
    const route = new URL(String(url)).pathname;
    seen.push(init?.method === "POST" ? JSON.parse(String(init.body)).content : route);
    return init?.method === "POST"
      ? Response.json({ id: 91, content: "eyes" }, { status: 201 })
      : new Response(null, { status: 204 });
  };
  const finish = await acknowledge("org/repo", 123, "token", request);
  await finish();
  assert.deepEqual(seen, ["eyes", "/repos/org/repo/issues/comments/123/reactions/91"]);
});
test("a denied reaction cannot fail the actual task", async () => {
  const finish = await acknowledge(
    "org/repo",
    123,
    "test",
    async () => new Response(null, { status: 403 }),
  );
  await finish();
});

test("a pre-existing eyes reaction is left alone", async () => {
  let calls = 0;
  const finish = await acknowledge("org/repo", 123, "token", async (_url, init) => {
    calls++;
    assert.equal(init?.method, "POST");
    return Response.json({ id: 91, content: "eyes" });
  });
  await finish();
  assert.equal(calls, 1);
});
