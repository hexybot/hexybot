import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { audit, compare, history, markdown, policy, publish } from "../src/recommend.ts";

const config = { repo: "demo/app", repoId: 7 };
const head = "a".repeat(40);
const files = {
  "package.json": '{"scripts":{"check":"node --test"}}',
  "AGENTS.md": "Run `npm run gone` and `npm run check`.",
};
const scan = (f = files, c: unknown = config) => audit(policy(c), head, new Map(Object.entries(f)));
const fixed = { ...files, "AGENTS.md": "Run `npm run check`." };
test("compare script evidence without quoting untrusted instructions", () => {
  const report = compare(scan(fixed), scan());
  assert.deepEqual(
    report.open.filter((x) => x.status === "new").map((x) => x.id),
    ["commands"],
  );
  assert.match(markdown(report), /AGENTS.md:1/);
  assert.doesNotMatch(markdown(report), /gone/);
  assert.ok(report.delta !== null && report.delta < 0);
  assert.equal(scan({ ...files, "package.json": "{" }).scores.testing, null);
});
test("history separates repositories and never resolves through a gap", () => {
  const db = new DatabaseSync(":memory:");
  const log = history(db, policy(config));
  log.record(scan());
  log.decide("commands", "dismiss");
  assert.equal(
    log.weekly().open.some((x) => x.id === "commands"),
    false,
  );
  assert.equal(
    history(db, policy({ ...config, repoId: 8 }))
      .record(scan(files, { ...config, repoId: 8 }))
      .open.find((x) => x.id === "commands")?.status,
    "new",
  );
  assert.ok(!log.record(scan({ ...files, "package.json": "{" })).resolved.includes("commands"));
  assert.ok(log.record(scan(fixed)).resolved.includes("commands"));
  assert.equal(log.record(scan()).open.find((x) => x.id === "commands")?.status, "regressed");
  assert.equal(log.weekly().resolved.includes("commands"), false);
  db.close();
});
test("learning counts independent evidence and scopes rules", () => {
  const c = {
    ...config,
    rules: [{ scope: "src/", require: "test/cart.ts" }],
    events: [1, 1, 2, 3].map((id) => ({ kind: "review", id })),
  };
  assert.ok(!scan(files, c).open.some((x) => x.id.startsWith("rule-")));
  const result = audit(policy(c), head, new Map([...Object.entries(files), ["src/a.ts", ""]]));
  assert.ok(result.open.some((x) => x.id.startsWith("rule-")));
  assert.match(result.open.find((x) => x.id === "learn-review")?.evidence ?? "", /3 distinct/);
  assert.throws(() => policy({ ...config, rules: [{ scope: "../", require: "test" }] }));
});
test("issue handoff checks identity, revision, readback and replay", async () => {
  const db = new DatabaseSync(":memory:");
  const log = history(db, policy(config));
  log.record(scan());
  let sha = "b".repeat(40),
    writes = 0;
  let issue = { number: 3 };
  const fake: typeof fetch = async (url, init) => {
    if (init?.method === "POST") {
      writes++;
      issue = { number: 3, ...JSON.parse(String(init.body)) };
      return Response.json(issue, { status: 201 });
    }
    return Response.json(
      String(url).endsWith("/app")
        ? { id: 7, full_name: config.repo, default_branch: "main" }
        : String(url).endsWith("/main")
          ? { sha }
          : issue,
    );
  };
  const send = () => publish(log, scan(), "commands", "fake", fake);
  await assert.rejects(send);
  assert.equal(writes, 0);
  sha = head;
  assert.equal(await send(), 3);
  await assert.rejects(send);
  assert.equal(writes, 1);
  db.close();
});
test("weekly briefing preserves the week's new items, snoozes expire and old reports are labelled", () => {
  const db = new DatabaseSync(":memory:");
  const log = history(db, policy(config), 1000);
  log.record(scan());
  log.record(scan());
  assert.equal(log.weekly().open.find((x) => x.id === "commands")?.status, "new");
  log.decide("commands", "snooze");
  assert.ok(!log.weekly().open.some((x) => x.id === "commands"));
  const later = history(db, policy(config), 1000 + 8 * 86400000).weekly();
  assert.equal(later.open.find((x) => x.id === "commands")?.status, "outstanding");
  assert.ok(later.gaps.some((x) => x.includes("old")));
  db.close();
});

test("new revisions cannot refile an unresolved issue and mismatched readback is uncertain", async () => {
  const db = new DatabaseSync(":memory:");
  const log = history(db, policy(config));
  let current = scan(),
    posts = 0;
  const fake: typeof fetch = async (url, init) => {
    if (init?.method === "POST") {
      posts++;
      return Response.json({ number: 4 }, { status: 201 });
    }
    return Response.json(
      String(url).endsWith("/app")
        ? { id: 7, full_name: config.repo, default_branch: "main" }
        : { sha: current.head },
    );
  };
  log.record(current);
  await assert.rejects(publish(log, current, "commands", "fake", fake));
  current = { ...current, head: "c".repeat(40) };
  log.record(current);
  await assert.rejects(publish(log, current, "commands", "fake", fake));
  assert.equal(posts, 1);
  db.close();
});
test("unavailable checks and partial inspection never close recommendations", () => {
  const log = history(new DatabaseSync(":memory:"), policy(config));
  const maintenance = { repoId: 7, evidence: ["private"], incomplete: false, task: "ci" };
  const first = log.record(scan(files, { ...config, maintenance }));
  assert.ok(first.open.some((x) => x.id === "maintenance-ci"));
  assert.doesNotMatch(markdown(first), /private/);
  const second = log.record(
    scan(
      { ...files, "AGENTS.md": "no commands" },
      { ...config, maintenance: { ...maintenance, incomplete: true, evidence: [] } },
    ),
  );
  assert.deepEqual(second.resolved, []);
  assert.equal(second.scores.guidance, null);
});
test("workflow checks distinguish job permissions, commands and invalid YAML", () => {
  const workflow = (content: string) =>
    audit(policy(config), head, new Map([[".github/workflows/check.yml", content]]));
  assert.ok(
    workflow('jobs: { ci: { permissions: "write-all" } }').open.some((x) => x.id === "permissions"),
  );
  assert.equal(
    workflow("jobs:\n  test:\n    run: |\n      permissions: write-all").scores.security,
    100,
  );
  assert.equal(workflow("jobs: [").scores.security, null);
});

test("offline CLI compares committed revisions, reports findings separately and persists a briefing", (t) => {
  const cwd = mkdtempSync(join(tmpdir(), "hexy-rec-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const git = (...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
  git("init", "-q");
  const commit = () => {
    git("add", ".");
    git(
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.invalid",
      "-c",
      "commit.gpgsign=false",
      "commit",
      "-qm",
      "fixture",
    );
    return git("rev-parse", "HEAD");
  };
  for (const [name, body] of Object.entries(fixed)) writeFileSync(join(cwd, name), body);
  const base = commit();
  writeFileSync(join(cwd, "AGENTS.md"), files["AGENTS.md"]);
  writeFileSync(join(cwd, "demo.ts"), "[10, 2].sort();\n");
  const tip = commit();
  writeFileSync(join(cwd, "AGENTS.md"), fixed["AGENTS.md"]);
  writeFileSync(join(cwd, "config.json"), JSON.stringify(config));
  const cli = (mode: string, ...args: string[]) =>
    JSON.parse(
      execFileSync(
        process.execPath,
        [
          fileURLToPath(new URL("../src/cli.ts", import.meta.url)),
          "recommend",
          mode,
          "config.json",
          ...args,
          "--json",
        ],
        { cwd, encoding: "utf8" },
      ),
    );
  const report = cli("scan", tip, base);
  assert.match(report.findings[0], /demo.ts:1/);
  assert.equal(report.open[0].id, "commands");
  cli("record", "state.sqlite", tip);
  assert.equal(cli("weekly", "state.sqlite").open[0].id, "commands");
});

test("trusted event imports accumulate across runs, expire and stay tenant bound", () => {
  const db = new DatabaseSync(":memory:");
  const log = history(db, policy(config), 1000);
  const packet = (id: number) => ({ repoId: 7, events: [{ kind: "repair", topic: "format", id }] });
  assert.throws(() => log.observe({ ...packet(1), repoId: 8 }));
  for (const id of [1, 1, 2, 3]) log.observe(packet(id));
  const observed = history(db, policy(config), 2000).withEvents();
  assert.ok(audit(observed, head, new Map()).open.some((x) => x.id === "learn-repair-format"));
  assert.equal(history(db, policy(config), 1000 + 31 * 86400000).withEvents().groups.size, 0);
  db.close();
});
