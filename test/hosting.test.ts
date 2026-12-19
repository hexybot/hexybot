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
