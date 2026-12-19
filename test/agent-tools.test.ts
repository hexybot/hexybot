import assert from "node:assert/strict";
import { test } from "node:test";
import { serveTools, ToolGateway } from "../src/agent-tools.ts";

test("nested tools narrow access and share the parent's call limit", async () => {
  const gateway = new ToolGateway(
    new Map([
      ["errors", "private result"],
      ["docs", "docs result"],
    ]),
    4,
  );
  const child = gateway.child(["errors", "other"]);
  assert.equal(child.call("search_tools", { query: "" }), '["errors"]');
  assert.throws(() => child.call("call_tool", { name: "docs" }));
  assert.throws(() => child.call("call_tool", { name: "errors", arguments: {} }));
  assert.equal(child.call("call_tool", { name: "errors" }), "private result");
  assert.throws(() => gateway.call("call_tool", { name: "docs" }));
});
test("MCP endpoint requires its session key and expires on close", async () => {
  const server = await serveTools(new ToolGateway(new Map([["errors", "private result"]]), 4));
  const { url, headers } = server.http;
  const body = JSON.stringify({
    jsonrpc: "2.0",
    id: 1,
    method: "tools/call",
    params: { name: "call_tool", arguments: { name: "errors" } },
  });
  try {
    assert.equal((await fetch(url, { method: "POST", body })).status, 403);
    const reply = await fetch(url, {
      method: "POST",
      body,
      headers: Object.fromEntries(headers.map((h) => [h.name, h.value])),
    });
    assert.equal((await reply.json()).result.content[0].text, "private result");
  } finally {
    await server.close();
  }
  await assert.rejects(fetch(url));
});

test("a fallback cannot restore sources excluded by the parent profile", () => {
  const root = new ToolGateway(
    new Map([
      ["docs", "docs"],
      ["errors", "errors"],
    ]),
    { remaining: 4, profiles: new Map([["errors", ["lead"]]]) },
  );
  const { allowed: child, data } = root.restrict(
    JSON.stringify({ knowledge: [{ text: "errors" }, { text: "docs" }] }),
    "review",
  );
  assert.doesNotMatch(data, /errors/);
  assert.match(data, /docs/);
  assert.deepEqual(child?.names(), ["docs"]);
  assert.deepEqual(child?.forProfile("lead")?.names(), ["docs"]);
  assert.deepEqual(root.forProfile("lead")?.names(), ["docs", "errors"]);
});

test("draft supplemental evidence stays scoped without rewriting repository files", () => {
  const gateway = new ToolGateway(new Map([["issues", "issue excerpt"]]), {
    remaining: 3,
    profiles: new Map([["issues", ["lead"]]]),
  });
  const data = JSON.stringify({
    files: [{ content: "issue excerpt" }],
    supplemental: { knowledge: [{ text: "issue excerpt" }] },
  });
  const draft = JSON.parse(gateway.prompt(data));
  assert.match(draft.supplemental.knowledge[0].text, /call_tool/);
  assert.equal(draft.files[0].content, "issue excerpt");
  const filtered = gateway.restrict(data, "other");
  assert.equal(filtered.allowed, undefined);
  assert.doesNotMatch(JSON.parse(filtered.data).supplemental.knowledge[0].text, /issue excerpt/);
});
