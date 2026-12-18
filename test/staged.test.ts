import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { snapshot } from "../src/core.ts";
import { stagedFiles } from "../src/local/staged.ts";

test("reads only staged changes, including initial commit and binary omissions", () => {
  const dir = mkdtempSync(join(tmpdir(), "hexy-staged-"));
  const git = (...args: string[]) => execFileSync("git", args, { cwd: dir, stdio: "pipe" });
  try {
    git("init");
    assert.deepEqual(stagedFiles(dir), []);
    writeFileSync(join(dir, "é space.txt"), "staged\n");
    writeFileSync(join(dir, "binary"), Buffer.from([0, 1, 2]));
    git("add", ".");
    writeFileSync(join(dir, "é space.txt"), "unstaged\n");
    const files = stagedFiles(dir);
    assert.match(files.find((f) => f.path === "é space.txt")?.patch ?? "", /\+staged/);
    assert.doesNotMatch(files.find((f) => f.path === "é space.txt")?.patch ?? "", /unstaged/);
    assert.ok(files.find((f) => f.path === "binary")?.reason);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("supports changes below root, detects renames, symlinks, delete and large changes", () => {
  const dir = mkdtempSync(join(tmpdir(), "hexy-"));
  const git = (...args: string[]) =>
    execFileSync(
      "git",
      [
        "-c",
        "user.name=Fixture",
        "-c",
        "user.email=test@example.invalid",
        "-c",
        "commit.gpgsign=false",
        ...args,
      ],
      { cwd: dir, stdio: "pipe" },
    );
  try {
    git("init");
    mkdirSync(join(dir, "sub"));
    writeFileSync(join(dir, "old"), "one\ntwo\nthree\nfour\nfive\n");
    writeFileSync(join(dir, "gone"), "remove me\n");
    git("add", ".");
    git("commit", "-qm", "base");
    git("mv", "old", "sub/new");
    writeFileSync(join(dir, "sub/new"), "one\ntwo\nthree\nfour\nupdated\n");
    git("rm", "gone");
    symlinkSync("sub/new", join(dir, "link"));
    writeFileSync(join(dir, "large"), "a".repeat(70000));
    git("add", ".");
    const files = stagedFiles(join(dir, "sub"));
    assert.equal(files.find((f) => f.path === "sub/new")?.previousPath, "old");
    assert.match(files.find((f) => f.path === "link")?.reason ?? "", /symlink/);
    assert.ok(files.find((f) => f.path === "large")?.reason);
    const selected = snapshot(files);
    assert.deepEqual(
      selected.files.map((f) => f.lines),
      [[5]],
    );
    assert.equal(selected.skipped.length, 3);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
