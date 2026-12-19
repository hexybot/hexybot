import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { journal } from "../src/compliance/history.ts";
import { configure, inspector } from "../src/compliance/index.ts";
import { syncStatus } from "../src/compliance/status.ts";

test("live compliance status replaces old results and removes closed PRs without touching main or history", async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "hex-status-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const file = join(directory, "private.sqlite");
  const id = "1/2",
    repo = "owner/project",
    base = "a".repeat(40);
  const policy = configure({ compliance: { enabled: true, frameworks: ["PCI-DSS"] } })!;
  let branch = "main",
    badPolicy = false;
  let unavailable = false;
  let currentPolicy = policy as typeof policy | undefined;
  let head = "b".repeat(40),
    state = "open",
    partial = false,
    fail = false;
  let afterRead: (() => void) | undefined;
  const read = async (path: string) => {
    if (path.endsWith("/pulls/10")) {
      if (unavailable) throw new Error("private API diagnostics");
      const response = {
        number: 10,
        state,
        base: { ref: branch, repo: { id: 2 } },
        head: { sha: head, repo: { id: 2 } },
      };
      const then = afterRead;
      afterRead = undefined;
      then?.();
      return response;
    }
    if (path.includes("/git/ref/heads/"))
      return { ref: "refs/heads/" + path.split("/").at(-1), object: { sha: base } };
    assert.equal(path, "/repos/owner/project");
    return { id: 2, owner: { id: 1 }, default_branch: branch };
  };
  const scanTree = (sha: string) => {
    if (fail) throw new Error("private output");
    const audit = inspector(policy);
    audit.file("private.ts", [[1, "logger.info(card.cvv)"]]);
    if (partial) audit.skip("scan limit");
    return { ...audit.report(), commit: sha, treeEntries: 1 };
  };
  const sync = (scope: string, enabled = true) =>
    syncStatus(
      { file, id, repo, scope, enabled },
      {
        read,
        policy: (sha) => {
          assert.equal(sha, base);
          if (badPolicy) throw new Error("private policy details");
          return currentPolicy;
        },
        scan: scanTree,
      },
    );
  const statuses = (target = id) => {
    const log = journal(file, [target], false);
    try {
      return log.statuses(target);
    } finally {
      log.close();
    }
  };
  assert.equal((await sync("10", false)).status, "disabled");
  currentPolicy = undefined;
  assert.equal((await sync("10")).status, "disabled");
  currentPolicy = policy;
  assert.equal((await sync("default")).status, "findings");
  assert.equal((await sync("10")).status, "findings");
  assert.equal(statuses().length, 2);
  assert.deepEqual(statuses("1/3"), []);
  assert.doesNotMatch(JSON.stringify(statuses()), /private\.ts|card\.cvv/);
  head = "c".repeat(40);
  partial = true;
  assert.equal((await sync("10")).status, "partial");
  assert.equal(statuses().find((s) => s.scope === "pr:10")?.head, head);
  assert.equal(statuses().length, 2);
  fail = true;
  assert.equal((await sync("10")).status, "error");
  assert.equal(statuses().find((s) => s.scope === "pr:10")?.status, "error");
  assert.doesNotMatch(JSON.stringify(statuses()), /private output/);
  fail = false;
  badPolicy = true;
  assert.equal((await sync("10")).status, "error");
  assert.equal(statuses().find((s) => s.scope === "pr:10")?.policyDigest, undefined);
  badPolicy = false;
  partial = false;
  assert.equal((await sync("10")).status, "findings");
  afterRead = () => {
    unavailable = true;
  };
  assert.equal((await sync("10")).status, "error");
  const unverified = statuses().find((s) => s.scope === "pr:10");
  assert.equal(unverified?.status, "error");
  assert.equal(unverified?.coverage, undefined);
  assert.equal(unverified?.head, head);
  assert.equal((await sync("10")).status, "error");
  unavailable = false;
  afterRead = () => {
    head = "d".repeat(40);
  };
  assert.equal((await sync("10")).status, "stale");
  assert.equal(statuses().find((s) => s.scope === "pr:10")?.status, "error");

  afterRead = () => {
    state = "closed";
  };
  assert.equal((await sync("10")).status, "removed");
  assert.deepEqual(
    statuses().map((s) => s.scope),
    ["default"],
  );
  assert.equal((await sync("10")).status, "removed");
  state = "open";
  partial = false;
  assert.equal((await sync("10")).status, "findings");
  afterRead = () => {
    branch = "trunk";
  };
  assert.equal((await sync("10")).status, "stale");
  assert.equal(statuses().find((s) => s.scope === "pr:10")?.status, "findings");
  state = "closed";
  assert.equal((await sync("10")).status, "removed");
  assert.deepEqual(
    statuses().map((s) => s.scope),
    ["default"],
  );
  currentPolicy = undefined;
  assert.equal((await sync("default")).status, "disabled");
  assert.deepEqual(statuses(), []);
});

test("the audit fetches the exact selected commit beyond a shallow checkout", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "hex-status-fetch-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const remote = join(dir, "remote"),
    checkout = join(dir, "checkout");
  mkdirSync(remote);
  const git = (cwd: string, ...args: string[]) =>
    execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  git(remote, "init", "-q");
  git(remote, "config", "user.email", "test@example.invalid");
  git(remote, "config", "user.name", "Test");
  writeFileSync(join(remote, "example.ts"), "export const value = 1;\n");
  git(remote, "add", "example.ts");
  git(remote, "commit", "-qm", "base");
  git(dir, "clone", "--depth=1", "file://" + remote, checkout);
  const base = git(checkout, "rev-parse", "HEAD");
  writeFileSync(join(remote, "example.ts"), "export const value = 2;\n");
  git(remote, "commit", "-qam", "new head");
  const head = git(remote, "rev-parse", "HEAD");
  assert.throws(() => git(checkout, "cat-file", "-e", head));
  const source = resolve("src/compliance/local.ts");
  execFileSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `import { ensureAuditCommit } from ${JSON.stringify(source)}; ensureAuditCommit(process.argv[1]);`,
      head,
    ],
    { cwd: checkout },
  );
  assert.equal(git(checkout, "cat-file", "-t", head), "commit");
  assert.equal(git(checkout, "rev-parse", "HEAD"), base);
});
