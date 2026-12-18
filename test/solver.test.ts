import assert from "node:assert/strict";
import { test } from "node:test";
import { lockChanges } from "../src/drafts/solver.ts";
import { gitHash } from "../src/drafts/tree.ts";

test("the solver imports only declared lockfiles and checks the exact bytes", () => {
  const path = "packages/app/pnpm-lock.yaml";
  const bytes = Buffer.from("old");
  const files = new Map([[path, { path, mode: "100644", bytes, sha: gitHash("blob", bytes) }]]);
  const data = Buffer.from("new").toString("base64");
  const run = (name: string, body: string) =>
    lockChanges(files, [path], JSON.stringify({ [name]: body }), "fake");
  assert.equal(run(path, data).get(path)?.bytes.toString(), "new");
  assert.equal(files.get(path)?.bytes.toString(), "old");
  assert.throws(() => run("package.json", data));
  assert.throws(() => run(path, "!!!!"));
  assert.throws(() => run(path, Buffer.from("api_key=hidden-token").toString("base64")));
});
test("offline npm resolves a workspace update without running lifecycle scripts", {
  skip: !process.env.HEXYBOT_SANDBOX_SMOKE_IMAGE,
}, async () => {
  const { solve } = await import("../src/drafts/solver.ts");
  const { readFile } = await import("node:fs/promises");
  const image = process.env.HEXYBOT_SANDBOX_SMOKE_IMAGE;
  assert.ok(image);
  const project = {
    "package.json": JSON.stringify({
      name: "demo",
      version: "1.0.0",
      workspaces: ["packages/*"],
      scripts: { prepare: "exit 9" },
    }),
    "packages/lib/package.json": JSON.stringify({ name: "lib", version: "2.1.0" }),
    "package-lock.json": "{}",
    "resolve.mjs": await readFile("runner/resolve.mjs", "utf8"),
    "config.json": JSON.stringify({
      command: [
        "npm",
        "install",
        "--package-lock-only",
        "--no-audit",
        "--offline",
        "--ignore-scripts",
      ],
      locks: ["package-lock.json"],
    }),
  };
  const files = new Map(
    Object.entries(project).map(([path, content]) => {
      const bytes = Buffer.from(content);
      return [path, { path, bytes, mode: "100644", sha: gitHash("blob", bytes) }];
    }),
  );
  const result = await solve(
    files,
    { command: ["node", "resolve.mjs", "config.json"], locks: ["package-lock.json"] },
    image,
    AbortSignal.timeout(30000),
    "test",
  );
  const lock = JSON.parse(result.get("package-lock.json")?.bytes.toString() ?? "{}");
  assert.equal(lock.packages["packages/lib"].version, "2.1.0");
  assert.equal(lock.packages["node_modules/lib"].link, true);
});
