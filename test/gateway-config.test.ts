import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { gatewayConfig } from "../src/automation/gateway-config.ts";

test("gateway settings are bounded and invalid values do not appear in errors", () => {
  assert.deepEqual(gatewayConfig({}, 2), { port: 8484, workers: 2 });
  assert.deepEqual(gatewayConfig({ HEXYBOT_PORT: "9000", HEXYBOT_WORKERS: "4" }, 2), {
    port: 9000,
    workers: 4,
  });
  assert.throws(() => gatewayConfig({ HEXYBOT_WORKERS: "synthetic-secret" }, 2), {
    message: "Invalid HEXYBOT_WORKERS. Expected an integer from 1 to 32.",
  });
  assert.throws(() => gatewayConfig({ HEXYBOT_PORT: "65536" }, 2), {
    message: "Invalid HEXYBOT_PORT. Expected an integer from 1 to 65535.",
  });
});

test("gateway command exposes setting names on stderr without printing their values", (t) => {
  const cwd = mkdtempSync(join(tmpdir(), "hexybot-gateway-config-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const result = spawnSync(
    process.execPath,
    [
      fileURLToPath(new URL("../src/cli.ts", import.meta.url)),
      "gateway",
      fileURLToPath(new URL("../examples/installation.json", import.meta.url)),
      join(cwd, "queue.sqlite"),
    ],
    {
      encoding: "utf8",
      env: {
        PATH: process.env.PATH,
        HEXYBOT_STATE_SECRET: "s".repeat(32),
        HEXYBOT_PORT: "private-fixture",
      },
    },
  );
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Invalid HEXYBOT_PORT/);
  assert.doesNotMatch(result.stdout + result.stderr, /private-fixture/);
});
