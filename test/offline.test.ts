import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { offline } from "../src/offline.ts";

test("self-review reads committed changes, hides source and credentials and pins the PR base", async (t) => {
  const cwd = mkdtempSync(join(tmpdir(), "hex-self-"));
  t.after(() => rmSync(cwd, { force: true, recursive: true }));
  const git = (...args: string[]) =>
    execFileSync(
      "git",
      [
        "-c",
        "user.name=Test",
        "-c",
        "user.email=test@example.invalid",
        "-c",
        "commit.gpgsign=false",
        ...args,
      ],
      { cwd, encoding: "utf8" },
    ).trim();
  git("init", "-q");
  git("commit", "--allow-empty", "-qm", "start");
  const base = git("rev-parse", "HEAD");
  writeFileSync(join(cwd, "a.ts"), "if (count = 0) run();\n");
  writeFileSync(join(cwd, ".env"), "private\n");
  git("add", "-f", ".env", "a.ts");
  git("commit", "-qm", "change");
  const head = git("rev-parse", "HEAD");
  writeFileSync(join(cwd, "a.ts"), "staged\n");
  git("add", "a.ts");
  const summary = await offline(
    cwd,
    "pull_request",
    { pull_request: { base: { sha: base } } },
    head,
  );
  assert.match(summary, /Condition assigns a value/);
  assert.match(summary, /a.ts:1/);
  assert.match(summary, /1 file reviewed.*1 added line .*1 finding\b/);
  assert.doesNotMatch(summary, /count|staged|private|\.env/);
  assert.equal(await offline(cwd, "push", { before: base }, head), summary);
  assert.equal(await offline(cwd, "workflow_dispatch", {}, head), summary);
  await assert.rejects(offline(cwd, "push", { before: "--output=bad" }, head));
  assert.equal(git("show", ":a.ts"), "staged");
  if (process.env.TEST_DIST) {
    const event = join(cwd, "event"),
      out = join(cwd, "summary");
    writeFileSync(event, JSON.stringify({ before: base }));
    const bundle = new URL("../dist/action/index.js", import.meta.url);
    // A consumer using the Action has no HexyBot node_modules next to the bundle.
    const isolated = join(cwd, "action.mjs");
    writeFileSync(isolated, readFileSync(bundle));
    execFileSync(process.execPath, [isolated], {
      cwd,
      env: {
        PATH: process.env.PATH,
        INPUT_PHASE: "offline",
        GITHUB_EVENT_NAME: "push",
        GITHUB_EVENT_PATH: event,
        GITHUB_SHA: head,
        GITHUB_STEP_SUMMARY: out,
      },
    });
    assert.equal(readFileSync(out, "utf8").trim(), summary.trim());
  }
});

test("offline review uses the PR merge commit's first parent when the base advanced", async (t) => {
  const cwd = mkdtempSync(join(tmpdir(), "hexy-merge-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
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
      { cwd, encoding: "utf8", stdio: "pipe" },
    ).trim();
  git("init", "-q", "-b", "main");
  git("commit", "--allow-empty", "-qm", "base");
  const oldBase = git("rev-parse", "HEAD");
  git("switch", "-c", "fixture");
  for (let i = 0; i < 100; i++) writeFileSync(join(cwd, `a${i}.ts`), `// ${"x".repeat(600)}\n`);
  writeFileSync(join(cwd, "candidate.ts"), "if (count = 0) run();\n");
  git("add", ".");
  git("commit", "-qm", "add candidate");
  git("switch", "main");
  writeFileSync(join(cwd, "base-only.ts"), "if (count = 0) run();\n");
  git("add", ".");
  git("commit", "-qm", "advance base");
  const currentBase = git("rev-parse", "HEAD");
  git("merge", "--no-ff", "fixture", "-m", "PR merge");
  const summary = await offline(
    cwd,
    "pull_request",
    { pull_request: { base: { sha: oldBase } } },
    git("rev-parse", "HEAD"),
  );
  assert.match(summary, new RegExp(currentBase.slice(0, 12)));
  assert.match(summary, /101 files reviewed/);
  assert.match(summary, /candidate\.ts:1/);
  assert.doesNotMatch(summary, /base-only\.ts/);
});

test("the offline summary groups repeated diagnostics and preserves every location without source", async (t) => {
  const cwd = mkdtempSync(join(tmpdir(), "hex-output-"));
  t.after(() => rmSync(cwd, { force: true, recursive: true }));
  const git = (...args: string[]) =>
    execFileSync(
      "git",
      [
        "-c",
        "user.name=Test",
        "-c",
        "user.email=test@example.invalid",
        "-c",
        "commit.gpgsign=false",
        ...args,
      ],
      { cwd, encoding: "utf8" },
    ).trim();
  git("init", "-q");
  git("commit", "--allow-empty", "-qm", "base");
  writeFileSync(join(cwd, "a.ts"), "if (hidden = 0) run();\nif (hidden = 1) run();\n");
  writeFileSync(join(cwd, "b.ts"), "if (hidden = 0) run();\n[4, 13].sort();\n");
  git("add", ".");
  git("commit", "-qm", "example");
  const result = await offline(cwd, "workflow_dispatch", {}, git("rev-parse", "HEAD"));
  assert.match(result, /4 findings/);
  assert.match(result, /Medium · Condition assigns a value/);
  assert.equal(result.match(/Use a comparison/g)?.length, 1);
  for (const label of ["a.ts:1", "a.ts:2", "b.ts:1", "b.ts:2"]) assert.ok(result.includes(label));
  assert.doesNotMatch(result, /hidden|4, 13/);
  assert.match(result, /Tests weren’t run/);
});
