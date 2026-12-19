import assert from "node:assert/strict";
import test from "node:test";
import { hosting } from "../src/automation/hosting.ts";

test("self-hosting is offline and never inherits ambient or other installation keys", () => {
  const resolve = hosting({ CMD_API_KEY: "ambient", HEXYBOT_INSTALLATION_9__CMD_API_KEY: "other" });
  const repo: NodeJS.ProcessEnv = {};
  resolve(8, repo);
  assert.deepEqual(repo, {});
});

test("resolve each model key once, keeping state and authorization repository-local", () => {
  const resolve = hosting({
    HEXYBOT_INSTALLATION_8__CMD_API_KEY: "org",
    HEXYBOT_INSTALLATION_8__OPENAI_API_KEY: "org",
    HEXYBOT_INSTALLATION_8__HEXYBOT_STATE_SECRET: "forbidden",
    HEXYBOT_BACKEND_8__OPENAI_API_KEY: "backend",
    HEXYBOT_BACKEND_8__HEXYBOT_PI_API_KEY: "backend",
    HEXYBOT_BACKEND_8__HEXYBOT_DASHBOARD_ADMIN: "true",
  });
  const repo = { CMD_API_KEY: "repo" };
  resolve(8, repo);
  assert.deepEqual(repo, {
    CMD_API_KEY: "repo",
    OPENAI_API_KEY: "org",
    HEXYBOT_PI_API_KEY: "backend",
  });
  assert.throws(() => resolve(8, { CMD_API_KEY: " " }));
});

test("environment switches cannot enable hosted admission", () => {
  assert.throws(() => hosting({ HEXYBOT_HOSTING: "hosted" }));
});

test("multi-gateway projects only enrolled knowledge credentials from the current installation", () => {
  const catalog = JSON.stringify({
    ownerId: 12,
    repositories: { 34: {}, 36: { disabled: true } },
    sources: {
      a: { kind: "linear", tasks: ["work"] },
      b: { kind: "mcp" },
      c: { kind: "web", package: "sample", tasks: ["question"], paths: ["src/"] },
    },
    defaults: { issues: "a", web: "c" },
  });
  const resolve = hosting({
    HEXYBOT_INSTALLATION_8__HEXYBOT_KNOWLEDGE: catalog,
    HEXYBOT_INSTALLATION_8__HEXYBOT_MCP_CONNECTIONS: JSON.stringify({
      a: { kind: "linear", ownerId: 12, repoIds: [34] },
      b: { ownerId: 12, repoIds: [35], token: "hidden" },
    }),
    HEXYBOT_INSTALLATION_8__BRAVE_SEARCH_API_KEY: "shared",
    HEXYBOT_INSTALLATION_9__CONTEXT7_API_KEY: "foreign",
    CONTEXT7_API_KEY: "ambient",
  });
  for (const [installation, id] of [
    [8, 35],
    [9, 34],
    [8, 36],
  ] as const) {
    const empty = {};
    resolve(installation, empty, id);
    assert.deepEqual(empty, {});
  }
  const repo: NodeJS.ProcessEnv = {};
  resolve(8, repo, 34);
  assert.equal(repo.HEXYBOT_KNOWLEDGE, catalog);
  assert.equal(repo.BRAVE_SEARCH_API_KEY, "shared");
  assert.equal(repo.CONTEXT7_API_KEY, undefined);
  assert.deepEqual(Object.keys(JSON.parse(repo.HEXYBOT_MCP_CONNECTIONS ?? "{}")), ["a"]);
  for (const setting of ["{", JSON.stringify({ ownerId: 12, repoId: 99, use: {} })]) {
    const local: NodeJS.ProcessEnv = { HEXYBOT_REPOSITORY_KNOWLEDGE: setting };
    resolve(8, local, 34);
    assert.equal(local.HEXYBOT_KNOWLEDGE, undefined);
    assert.equal(local.HEXYBOT_MCP_CONNECTIONS, undefined);
    assert.equal(local.BRAVE_SEARCH_API_KEY, undefined);
    const healthy: NodeJS.ProcessEnv = {};
    resolve(8, healthy, 34);
    assert.equal(healthy.HEXYBOT_KNOWLEDGE, catalog);
  }
  assert.throws(() => resolve(8, { HEXYBOT_KNOWLEDGE: "{}" }, 34));
});

test("a malformed hosted catalog disables knowledge without stopping startup", (t) => {
  const warn = t.mock.method(console, "warn", () => {});
  const resolve = hosting({ HEXYBOT_INSTALLATION_9__HEXYBOT_KNOWLEDGE: "{}" }, true);
  const affected: NodeJS.ProcessEnv = {};
  resolve(9, affected, 4);
  resolve(10, {}, 5);
  assert.equal(affected.HEXYBOT_KNOWLEDGE, undefined);
  assert.equal(warn.mock.callCount(), 1);
});
