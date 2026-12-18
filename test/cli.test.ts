import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const cli = fileURLToPath(
  new URL(process.env.TEST_DIST ? "../dist/cli.js" : "../src/cli.ts", import.meta.url),
);
test("offline preview uses only the index and leaves both trees unchanged", () => {
  const cwd = mkdtempSync(join(tmpdir(), "hexy-cli-"));
  const git = (...args: string[]) => execFileSync("git", args, { cwd });
  const cmd = (...args: string[]) =>
    spawnSync(
      process.execPath,
      ["--permission", "--allow-fs-read=*", "--allow-child-process", cli, ...args],
      { cwd, encoding: "utf8", env: { PATH: process.env.PATH, HOME: cwd } },
    );
  try {
    git("init", "--quiet");
    const preview = ["review", "--staged", "--dry-run", "--json"];
    assert.equal(cmd(...preview).status, 0);
    writeFileSync(join(cwd, "main.ts"), "staged\n");
    writeFileSync(join(cwd, ".env"), "unique-hidden-value\n");
    git("add", ".");
    writeFileSync(join(cwd, "main.ts"), "unstaged\n");
    const index = git("ls-files", "--stage");
    const result = cmd(...preview);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(JSON.parse(result.stdout).snapshot.skipped.length, 1);
    assert.match(result.stdout, /staged/);
    assert.doesNotMatch(result.stdout, /unstaged|unique-hidden-value/);
    assert.deepEqual(git("ls-files", "--stage"), index);
    assert.equal(readFileSync(join(cwd, "main.ts"), "utf8"), "unstaged\n");
    assert.equal(existsSync(join(cwd, ".hexybot")), false);
    assert.equal(cmd("review", "--staged", "--provider", "command-code").status, 1);
    assert.equal(cmd("review", "--staged").status, 2);
    assert.equal(cmd("review", "--bogus").status, 2);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

test("account diagnostics stay offline and logout removes only HexyBot's stored credential", () => {
  const cwd = mkdtempSync(join(tmpdir(), "hexy-account-"));
  const cmd = (...args: string[]) =>
    spawnSync(process.execPath, [cli, ...args], {
      cwd,
      encoding: "utf8",
      env: { PATH: process.env.PATH, HOME: cwd, CMD_API_KEY: "synthetic-value" },
    });
  try {
    const directory = join(cwd, ".hexybot");
    mkdirSync(directory, { mode: 0o700 });
    const file = join(directory, "codex.json");
    writeFileSync(file, "synthetic-content", { mode: 0o600 });
    const info = cmd("doctor");
    assert.equal(info.status, 0, info.stderr);
    assert.match(info.stdout, /file present/);
    assert.doesNotMatch(info.stdout, /synthetic/);
    assert.equal(cmd("logout", "codex").status, 0);
    assert.equal(existsSync(file), false);
    assert.ok(existsSync(directory));
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});
