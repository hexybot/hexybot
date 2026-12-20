import assert from "node:assert/strict";
import { test } from "node:test";
import { mcpStatus } from "../src/automation/mcp-status.ts";
import { mcp } from "../src/connectors/mcp.ts";

test("portable MCP serves only authorized fixed reads and rejects client arguments", async () => {
  let calls = 0;
  const scope = {
    installation: 1,
    repository: "org/repo",
    repoId: 2,
    sources: new Map([
      [
        "manual",
        async () => {
          calls++;
          return "bounded excerpt";
        },
      ],
    ]),
  };
  const endpoint = "https://worker.example.test/mcp";
  const token = "a".repeat(64);
  const request: typeof fetch = async (url, init) =>
    mcpStatus(new Request(url, init), async (key) => (key === token ? scope : 401));
  const rpc = async (method: string, params: object = {}) =>
    (
      await request(endpoint, {
        method: "POST",
        headers: {
          ["Authorization"]: `Bearer ${token}`,
          Accept: "application/json, text/event-stream",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      })
    ).json();
  const name = "hexybot_read_manual";
  assert.deepEqual(
    (await rpc("tools/list")).result.tools.map((t: { name: string }) => t.name),
    ["hexybot_repository_status", name],
  );
  for (const params of [{ name, arguments: { page: 3 } }, { name: "hexybot_read_other" }]) {
    assert.equal((await rpc("tools/call", params)).error.code, -32602);
  }
  assert.equal(calls, 0);
  const reply = await mcp(
    { endpoint, tokenEnv: "KEY", tools: { [name]: { readOnly: true, arguments: {} } } },
    { tool: name },
    { KEY: token },
    request,
  );
  assert.deepEqual((reply as { content: unknown }).content, [
    { type: "text", text: "bounded excerpt" },
  ]);
  assert.equal(calls, 1);
  scope.sources.set("manual", async () => {
    throw Error("secret");
  });
  const unavailable = await rpc("tools/call", { name });
  assert.equal(unavailable.result.isError, true);
  assert.doesNotMatch(JSON.stringify(unavailable), /secret/);
});
