import assert from "node:assert/strict";
import { test } from "node:test";
import {
  catalog,
  configure,
  propose,
  report,
  sample,
  workInProgress,
} from "../src/recipes/index.ts";

const scope = { repo: "org/repo", repoId: 7 };
const now = Date.parse("2026-02-10T12:00:00Z");
const sha = "a".repeat(40);
const pr = {
  number: 1,
  title: "fix: preserve zero",
  state: "open",
  draft: false,
  updated_at: "2026-01-01T00:00:00Z",
  labels: [],
  base: { ref: "main" },
  head: { ref: "topic", sha, repo: { id: 7 } },
};
function run(id: string, input: object) {
  const [section] = report(
    configure({ ...scope, recipes: [id] }),
    { repoId: 7, ...input },
    now,
  ).sections;
  assert.ok(section);
  return section;
}

test("local suggestions are editable selections, never new permissions", () => {
  assert.deepEqual(propose("Check failed CI and flaky tests daily"), ["ci", "flaky"]);
  assert.deepEqual(propose("Release notes and stale issues after 14 days"), ["stale", "release"]);
  assert.deepEqual(propose("send mail to everyone"), []);
  for (const change of [
    { repo: "../test" },
    { repoId: 0 },
    { recipes: ["merge"] },
    { recipes: [] },
    { recipes: ["ci", "ci"] },
    { staleDays: 0 },
    { maxReads: 10000 },
    { publish: true },
    { notify: "everyone" },
  ])
    assert.throws(() => configure({ ...scope, recipes: ["ci"], ...change }));
  const policy = configure({ ...scope, recipes: Object.keys(catalog) });
  assert.throws(() => report(policy, { repoId: 8 }, now));
  const preview = report(policy, sample(7, now), now);
  assert.ok(preview.sections.every((s) => s.items.length && !s.incomplete));
  assert.equal(preview.sections.length, Object.keys(catalog).length);
  assert.equal(run("ci", {}).incomplete, true);
  assert.equal(run("ci", { jobs: [] }).incomplete, false);
});

test("WIP matches human markers in title or commits, not substrings", () => {
  assert.ok(workInProgress("feature", ["fix: [WiP] unfinished"]));
  assert.ok(workInProgress("Work in progress — feature", []));
  assert.ok(workInProgress("🚧 hold", []));
  assert.equal(workInProgress("fix swipe gestures", ["wiper"]), false);
});

test("stale reminders honor exclusions and stack dependencies", () => {
  const result = run("stale", {
    issues: [
      { ...pr, number: 4 },
      { ...pr, number: 5, labels: [{ name: "pinned" }] },
      { ...pr, number: 6, pull_request: {} },
    ],
    pulls: [
      pr,
      { ...pr, number: 2, draft: true },
      { ...pr, number: 3, base: { ref: "topic" }, updated_at: new Date(now).toISOString() },
    ],
  });
  assert.equal(result.items.length, 2);
  assert.match(result.items.join(" "), /supports #3/);
  assert.match(result.items.join(" "), /Issue #4/);
  assert.equal(
    run("stale", { issues: [], pulls: [{ ...pr, updated_at: "invalid" }] }).incomplete,
    true,
  );
});

test("branch suggestions exclude protected, changed, default, forked and stacked refs; incomplete evidence suppresses candidates", () => {
  const merged = { ...pr, state: "closed", merged_at: new Date(now).toISOString() };
  const data = {
    pulls: [merged],
    defaultBranch: "main",
    branches: [{ name: "topic", protected: false, commit: { sha } }],
  };
  assert.equal(run("branches", data).items.length, 1);
  for (const change of [
    { partial: ["pulls"] },
    { defaultBranch: "topic" },
    { pulls: [merged, { ...pr, number: 2, base: { ref: "topic" } }] },
    { pulls: [merged, pr] },
    { pulls: [{ ...merged, head: { ...pr.head, repo: { id: 77 } } }] },
    { branches: [{ ...data.branches[0], protected: true }] },
    { branches: [{ ...data.branches[0], commit: { sha: "b".repeat(40) } }] },
  ])
    assert.equal(run("branches", { ...data, ...change }).items.length, 0);
});

test("release and update groups use merge window and bot identity", () => {
  const merged = { ...pr, state: "closed", merged_at: new Date(now).toISOString() };
  assert.deepEqual(
    run("release", {
      defaultBranch: "main",
      pulls: [
        pr,
        merged,
        { ...merged, number: 2, base: { ref: "dev" } },
        { ...merged, number: 3, merged_at: "2025-01-01T00:00:00Z" },
      ],
    }).items,
    ["Fixes · fix: preserve zero (#1)"],
  );
  const bot = { id: 49699333, type: "Bot", login: "dependabot[bot]" };
  const pulls = [
    { ...pr, user: bot },
    { ...pr, number: 2, user: { ...bot, id: 29139614, login: "renovate[bot]" } },
    { ...pr, number: 3, user: { ...bot, type: "User" } },
  ];
  assert.deepEqual(run("updates", { pulls }).items, ["Dependency updates · #1, #2"]);
});

test("CI includes the failing step and flakiness requires opposite outcomes for one test, suite and SHA on distinct attempts", () => {
  const job = {
    run_id: 12,
    head_sha: sha,
    name: "Check",
    conclusion: "failure",
    steps: [{ name: "Run tests", conclusion: "failure" }],
  };
  assert.match(run("ci", { jobs: [job] }).items[0] ?? "", /12.*Run tests/);
  const fail = { suite: "node24", name: "login", sha, attempt: "1", result: "failure" };
  const pass = { ...fail, attempt: "2", result: "success" };
  assert.match(run("flaky", { tests: [fail, pass] }).items[0] ?? "", /login/);
  for (const change of [
    { attempt: "1" },
    { sha: "b".repeat(40) },
    { suite: "node26" },
    { name: "logout" },
  ])
    assert.equal(run("flaky", { tests: [fail, { ...pass, ...change }] }).items.length, 0);
});

test("doc hits, test gaps, production error correlation and support intake use bounded evidence without copying bodies", () => {
  const changes = [{ path: "src/parse.ts", removed: ["oldName"] }];
  const docs = [{ path: "docs/setup.md", text: "oldNameSuffix\nTry oldName." }];
  assert.deepEqual(run("docs", { changes, docs }).items, [
    "docs/setup.md:2 · check oldName against src/parse.ts",
  ]);
  assert.match(run("review", { changes }).items[0] ?? "", /src\/parse.ts/);
  assert.equal(
    run("review", { changes: [...changes, { path: "test/parse.test.ts", removed: [] }] }).items
      .length,
    0,
  );
  const errors = [
    {
      id: 42,
      source: "sentry",
      platform: "ios",
      release: sha,
      paths: ["src/parse.ts"],
      body: "private",
    },
  ];
  const commits = [{ sha, paths: ["src/parse.ts"] }];
  assert.match(run("errors", { errors, commits }).items[0] ?? "", /42.*aaaaaaaa/);
  assert.doesNotMatch(JSON.stringify(run("errors", { errors, commits: [] })), /private|aaaaaaaa/);
  const tickets = [
    { id: 1, component: "login", fingerprint: "abc", body: "private" },
    { id: 2, component: "login", fingerprint: "abc" },
  ];
  assert.deepEqual(run("support", { tickets }).items, ["Draft issue · login · reports #1, #2"]);
});

test("incident triage distinguishes runtime failures and correlates only exact release evidence", () => {
  assert.deepEqual(propose("Android crashes from Firebase Crashlytics"), ["errors"]);
  assert.deepEqual(propose("Trigger.dev run failures and Cloudflare Workers logs"), ["errors"]);
  const events = [
    {
      format: "incident-v1",
      source: "rustrak",
      platform: "ios",
      kind: "crash",
      id: "group-3",
      release: sha,
      paths: ["src/app.ts"],
      log: "raw log",
    },
    {
      format: "incident-v1",
      source: "google-play",
      platform: "android",
      kind: "anr",
      id: "group-3",
      build: "310",
    },
    {
      format: "incident-v1",
      source: "cloudflare",
      platform: "workers",
      kind: "configuration-change",
      id: "version-a",
      release: sha,
    },
    {
      format: "incident-v1",
      source: "trigger-dev",
      platform: "backend",
      kind: "failed-run",
      id: "run_7",
      release: "b".repeat(40),
      paths: ["src/app.ts"],
    },
    {
      format: "incident-v1",
      source: "another-provider",
      platform: "web",
      kind: "error",
      id: "group-4",
      release: sha,
      paths: ["src/other.ts"],
    },
  ];
  const commits = [
    { sha, paths: ["src/other-commit.ts"] },
    { sha, paths: ["src/app.ts"] },
  ];
  const section = run("errors", { errors: events, commits });
  assert.equal(section.incomplete, false);
  assert.deepEqual(section.items, [
    "rustrak / ios / crash #group-3 · inspect overlapping paths at aaaaaaaaaaaa",
    "google-play / android / anr #group-3 (build 310) · map the affected build to a commit",
    "cloudflare / workers / configuration-change #version-a · no repository path evidence",
    "trigger-dev / backend / failed-run #run_7 · no matching commit evidence",
    "another-provider / web / error #group-4 · no matching commit evidence",
  ]);
  assert.doesNotMatch(JSON.stringify(section), /raw log|src\/app/);
  for (const invalid of [
    { id: "https://private.example/123" },
    { release: "v1" },
    { platform: "ios\n@here" },
  ]) {
    assert.ok(run("errors", { errors: [{ ...events[0], ...invalid }], commits }).incomplete);
  }
  assert.ok(run("errors", { errors: events, commits, partial: ["errors"] }).incomplete);
});

test("malformed or conflicting evidence never clears a hold or suggests a branch", () => {
  const merged = { ...pr, state: "closed", merged_at: new Date(now).toISOString() };
  const data = {
    defaultBranch: "main",
    branches: [{ name: "topic", protected: false, commit: { sha } }],
    pulls: [merged, { ...pr, number: 2, state: "unknown" }],
  };
  assert.ok(run("wip", data).incomplete);
  for (const input of [
    data,
    {
      ...data,
      pulls: [merged],
      branches: [...data.branches, { ...data.branches[0], protected: true }],
    },
    { ...data, pulls: [merged, { ...pr, number: 2, base: { ref: "main", repo: { id: 99 } } }] },
  ]) {
    const section = run("branches", input);
    assert.ok(section.incomplete);
    assert.deepEqual(section.items, []);
  }
  assert.ok(run("weekly", { ...data, pulls: [], issues: [{}] }).incomplete);
});
