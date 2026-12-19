import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

const notice = readFileSync("LICENSE", "utf8").trim();
for (const entry of ["dist/cli.js", "dist/action/index.js"])
  assert.ok(readFileSync(entry, "utf8").includes(notice), "Missing distribution license.");
execFileSync(
  process.execPath,
  [
    "--test",
    "test/cli.test.ts",
    "test/release-evidence.test.ts",
    "test/graph.test.ts",
    "test/github.test.ts",
    "test/conversation.test.ts",
    "test/recipe-action.test.ts",
    "test/recipe-chat.test.ts",
    "test/offline.test.ts",
  ],
  {
    stdio: "inherit",
    env: { ...process.env, TEST_DIST: "1" },
  },
);
