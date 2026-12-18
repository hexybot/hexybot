import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";

for (const entry of ["dist/cli.js", "dist/action/index.js"])
  assert.ok(existsSync(entry), "Build HexyBot first.");
execFileSync(
  process.execPath,
  [
    "--test",
    "test/cli.test.ts",
    "test/graph.test.ts",
    "test/github.test.ts",
    "test/offline.test.ts",
  ],
  {
    stdio: "inherit",
    env: { ...process.env, TEST_DIST: "1" },
  },
);
