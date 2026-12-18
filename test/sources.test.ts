import assert from "node:assert/strict";
import test from "node:test";
import { eligible, stale } from "../src/sources/select.ts";

test("only the most recent failure on the current head survives twelve hours", () => {
  const now = Date.parse("2026-01-01T12:00Z");
  const run = {
    id: 1,
    workflow_id: 2,
    head_sha: "abc",
    status: "completed",
    conclusion: "failure",
    updated_at: "2026-01-01T00:00Z",
    run_number: 5,
    event: "push",
  };
  assert.deepEqual(stale([run], "abc", now), [run]);
  assert.deepEqual(stale([run], "abc", now - 1), []);
  assert.deepEqual(stale([run], "other", now), []);
  for (const status of ["queued", "in_progress", "completed"])
    assert.deepEqual(
      stale([run, { ...run, id: 3, run_number: 6, status, conclusion: "success" }], "abc", now),
      [],
    );
});
test("ready gated labels and delegation respect reassignment, opt-out and routing", () => {
  const rule = { state: "ready", label: "bot", ignore: "stop", agent: "agent", route: "web" };
  const item = { state: "ready", labels: ["bot", "web"], assignee: null, delegate: null };
  assert.ok(eligible(rule, item));
  assert.ok(eligible(rule, { ...item, labels: ["web"], delegate: "agent" }));
  assert.ok(!eligible(rule, { ...item, assignee: "human" }));
  assert.ok(!eligible(rule, { ...item, state: "backlog" }));
  assert.ok(!eligible(rule, { ...item, labels: ["bot"] }));
  assert.ok(!eligible(rule, { ...item, labels: ["bot", "web", "stop"] }));
});

import { createHmac } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { policy } from "../src/automation/policy.ts";
import { github } from "../src/sources/github.ts";
import { type Tracker, tracker } from "../src/sources/trackers.ts";
import { wake } from "../src/sources/wake.ts";
import { type Policy, reconcile } from "../src/sources/worker.ts";

const config: Tracker = {
  kind: "qa",
  tenant: "workspace",
  project: "product",
  state: "ready",
  label: "bot",
  ignore: "skip",
  tokenEnv: "READ",
  endpoint: "https://qa.test/items",
};
const env = {
  READ: "fake-read",
  HEXYBOT_SOURCE_READ: "fake-github",
  HEXYBOT_SOURCE_WRITE: "fake-write",
  HEXYBOT_MODEL_KEY: "fake-model",
};
const item = {
  id: "qa1",
  title: "Incorrect result",
  description: "Expected three",
  private: true,
  updatedAt: "v1",
  labels: ["bot"],
  assignee: null,
  delegate: null,
  state: "ready",
};
const repo = { repo: "org/product", repoId: 1 };
const scope = { paths: ["lib.ts"], image: "image", check: ["test"] };
const settings: Policy = { ...repo, trackers: { qa: config }, drafts: { qa: scope } };
const head = "a".repeat(40);
function fake(
  row: typeof item,
  isPrivate = true,
  extra?: (url: string, init?: RequestInit) => unknown,
): typeof fetch {
  return async (input, init) => {
    const url = String(input);
    const data =
      url === config.endpoint
        ? { tenant: "workspace", project: "product", complete: true, items: [row] }
        : url.endsWith("/repos/org/product")
          ? {
              id: 1,
              full_name: repo.repo,
              private: isPrivate,
              archived: false,
              default_branch: "main",
            }
          : url.endsWith("/commits/main")
            ? { sha: head }
            : extra?.(url, init);
    assert.notEqual(data, undefined, url);
    return Response.json(data);
  };
}
test("disable gateway issue intake independently", () => {
  const p = policy({
    ...repo,
    installation: 2,
    owners: [1],
    mode: "triage",
    maxCalls: 2,
    enabled: true,
    githubIssues: false,
  });
  assert.equal(p.githubIssues, false);
});
test("draft once, recheck before writes and keep private reports out of state", async () => {
  const db = new DatabaseSync(":memory:");
  const row = { ...item };
  let calls = 0;
  const run = () =>
    reconcile(settings, db, {
      request: fake(row),
      env,
      current: () => true,
      publish: async (options) => {
        calls++;
        await options.authorize();
        assert.match(options.goal, /Incorrect result/);
        return { url: "https://github.com/org/product/pull/1", tree: head };
      },
    });
  assert.equal((await run())[0]?.action, "published");
  row.updatedAt = "v2";
  assert.equal((await run())[0]?.action, "published");
  assert.equal(calls, 1);
  assert.doesNotMatch(
    JSON.stringify(db.prepare("select * from source_jobs").all()),
    /Incorrect result/,
  );
  db.close();
});
test("a removed label stops publication and a public repository needs distinct approval", async () => {
  const db = new DatabaseSync(":memory:");
  const row = { ...item };
  const run = () =>
    reconcile({ ...settings, trackers: { qa: { ...config, publicLabel: "release" } } }, db, {
      request: fake(row, false),
      env,
      current: () => true,
      publish: async (options) => {
        row.labels = [];
        await options.authorize();
        return { url: "bad", tree: head };
      },
    });
  assert.equal((await run())[0]?.action, "private-repository-required");
  row.labels = ["bot", "release"];
  assert.equal((await run())[0]?.action, "blocked");
  db.close();
});
test("native Plan checks project, unshared ticket and eligible state", async () => {
  const c = {
    ...config,
    kind: "itsaplan" as const,
    tenant: "APP",
    project: "42",
    state: "7",
    label: "3",
  };
  const row = {
    ...item,
    id: 5,
    projectId: 42,
    columnId: 7,
    archivedAt: null,
    shareToken: null as string | null,
    labelIds: [3],
    assigneeUserId: null,
    delegateUserId: null,
  };
  const plan = tracker(
    "plan",
    c,
    env,
    fake(item, true, (url) => (url.endsWith("/issues/5") ? row : [{ id: 5 }])),
  );
  assert.equal((await plan.list())[0]?.id, "5");
  row.shareToken = "public";
  assert.deepEqual(await plan.list(), []);
  row.projectId = 9;
  await assert.rejects(plan.list());
});
test("Linear private team binding, labels and delegation", async () => {
  const pageInfo = { hasNextPage: false };
  const row = {
    ...item,
    archivedAt: null,
    trashed: false,
    team: { id: "t", visibility: "private" },
    project: { id: "product" },
    state: { id: "ready", type: "unstarted" },
    labels: { nodes: [], pageInfo },
    delegate: { id: "agent" },
  };
  const linear = tracker(
    "linear",
    { ...config, kind: "linear", scope: "t", agent: "agent" },
    env,
    async () =>
      Response.json({
        data: { organization: { id: "workspace" }, issues: { nodes: [row], pageInfo } },
      }),
  );
  assert.equal((await linear.list()).length, 1);
  row.team.visibility = "public";
  await assert.rejects(linear.list());
});
test("secret notification never forwards values and deduplicates delivery", async () => {
  const db = new DatabaseSync(":memory:");
  const messages: string[] = [];
  const request = fake(item, true, (url, init) => {
    if (url === "https://incident.test/") {
      messages.push(String(init?.body));
      return {};
    }
    assert.match(url, /hide_secret=true/);
    return [{ number: 3, state: "open", secret: "never-forward", validity: "active" }];
  });
  const run = () =>
    reconcile({ ...repo, maintenance: ["secrets"], notifyEnv: "ALERT" }, db, {
      request,
      env: { ...env, ALERT: "https://incident.test/" },
      current: () => true,
    });
  await run();
  await run();
  assert.equal(messages.length, 1);
  assert.match(messages.join(""), /rotate-and-investigate/);
  assert.doesNotMatch(messages.join(""), /never-forward/);
  db.close();
});
test("only signed fresh Plan wakeups pass", () => {
  const key = "a".repeat(32),
    body = Buffer.from("{}"),
    now = 1700000000000;
  const signature = createHmac("sha256", key).update("1700000000.{}").digest("hex");
  const headers = { "x-itsaplan-signature": `t=1700000000,v1=${signature}` };
  const secrets = { HEXYBOT_ITSAPLAN_SIGNING: key };
  assert.equal(wake("itsaplan", body, headers, secrets, now), signature);
  assert.throws(() => wake("itsaplan", body, headers, secrets, now + 61000));
  assert.throws(() => wake("itsaplan", Buffer.from("[]"), headers, secrets, now));
});
test("CI suppresses recent activity and runs a red-to-green check", async () => {
  const now = Date.now();
  let active = true;
  const request = fake(item, true, (url) =>
    url.includes("actions/runs")
      ? {
          workflow_runs: [
            {
              id: 5,
              workflow_id: 4,
              head_repository: { id: 1 },
              head_branch: "main",
              head_sha: head,
              run_number: 3,
              event: "push",
              status: "completed",
              conclusion: "failure",
              updated_at: new Date(now - 43200000).toISOString(),
            },
          ],
        }
      : active
        ? [{ base: { ref: "main" }, updated_at: new Date(now).toISOString() }]
        : [],
  );
  assert.deepEqual(await github(repo, "read", request).ci(12, now), []);
  active = false;
  const db = new DatabaseSync(":memory:");
  const result = await reconcile({ ...repo, maintenance: ["ci"], drafts: { ci: scope } }, db, {
    request,
    env,
    current: () => true,
    now: () => now,
    publish: async (o) => {
      assert.equal(o.repairBaseline, true);
      await o.authorize();
      return { url: "draft", tree: head };
    },
  });
  assert.equal(result[0]?.action, "published");
  db.close();
});

test("dependency failures produce scoped follow-ups, conflicts escalate and forks are excluded", async () => {
  const p = {
    user: { id: 49699333, login: "dependabot[bot]", type: "Bot" },
    number: 8,
    base: { ref: "main" },
    head: { ref: "dependabot/npm/package", sha: head, repo: { id: 1 } },
    draft: false,
    updated_at: "2025-01-01",
  };
  const detail = { ...p, state: "open", mergeable: true, mergeable_state: "unstable" };
  const request = fake(item, true, (url) =>
    url.includes("check-runs")
      ? {
          check_runs: [
            { id: 2, status: "completed", conclusion: "failure", completed_at: "2025-01-01" },
          ],
        }
      : url.endsWith("/pulls/8")
        ? detail
        : [p],
  );
  const api = github(repo, "fake", request);
  const now = Date.parse("2026-01-01");
  assert.equal((await api.updates(now))[0]?.parent?.sha, head);
  detail.mergeable = false;
  assert.equal((await api.updates(now))[0]?.action, "rebase-required");
  detail.mergeable = true;
  p.user = { id: 33, login: "author", type: "User" };
  p.head.ref = "fix/one";
  assert.equal((await api.updates(now, [33]))[0]?.source, "pullCi");
  assert.deepEqual(await api.updates(now, [11]), []);
  p.head.repo.id = 2;
  assert.deepEqual(await api.updates(now, [33]), []);
});
test("security updates use advisory metadata and never trust alert descriptions", async () => {
  const api = github(
    repo,
    "fake",
    fake(item, true, () => [
      {
        number: 42,
        state: "open",
        security_advisory: { severity: "critical", description: "never forward" },
        security_vulnerability: {
          package: { name: "example" },
          first_patched_version: { identifier: "2.0.0" },
        },
      },
    ]),
  );
  const result = await api.alerts("dependencies");
  assert.equal(result[0]?.priority, 1);
  assert.match(result[0]?.goal ?? "", /example.*2.0.0/);
  assert.doesNotMatch(JSON.stringify(result), /never forward/);
});

import { choose, verifyPull } from "../src/sources/verification.ts";

const suites = [
  { workflow: 5, paths: ["ios/**", "shared/**"], jobs: ["device"] },
  { workflow: 7, paths: ["android/**", "shared/**"], jobs: ["emulator"] },
];
test("renames and shared files select all matching suites", () => {
  assert.deepEqual(choose(suites, [{ filename: "shared/view.ts" }]), suites);
  assert.deepEqual(
    choose(suites, [{ filename: "other/new", previous_filename: "ios/view.ts" }]),
    suites.slice(0, 1),
  );
  assert.deepEqual(choose(suites, [{ filename: "docs/a" }]), []);
});
test("verification waits for matching PR runs, rejects skipped jobs and dispatches once per head", async () => {
  const db = new DatabaseSync(":memory:");
  const tree = "c".repeat(40);
  const run = {
    id: 18,
    workflow_id: 5,
    repository: { id: 1 },
    event: "pull_request",
    status: "completed",
    conclusion: "success",
    head_sha: head,
    pull_requests: [{ number: 12, base: { sha: head } }],
  };
  const job = { name: "device", head_sha: head, run_id: 18, conclusion: "skipped" };
  let calls = 0;
  const request = fake(item, true, (url, init) => {
    if (url.endsWith("/pulls/12"))
      return {
        state: "open",
        head: { sha: head, repo: { id: 1 } },
        base: { sha: head },
        changed_files: 1,
      };
    if (url.includes("/git/commits/")) return { tree: { sha: tree } };
    if (url.includes("/files?")) return [{ filename: "ios/app" }];
    if (url.includes("/runs?")) return { workflow_runs: [run] };
    if (url.includes("/jobs?")) return { jobs: [job] };
    if (url.endsWith("/dispatches")) {
      calls++;
      assert.deepEqual(JSON.parse(String(init?.body)), {
        ref: "main",
        inputs: { candidate_sha: head },
      });
      return { workflow_run_id: 18 };
    }
    if (url.endsWith("/runs/18")) return run;
  });
  const ctx = {
    db,
    repo,
    api: github(repo, "read", request),
    pr: 12,
    tree,
    env: { ...env, HEXYBOT_ACTIONS_WRITE: "fake" },
    request,
    authorize: async () => {},
  };
  assert.equal(await verifyPull(suites, ctx), "failed");
  job.conclusion = "success";
  assert.equal(await verifyPull(suites, ctx), "passed");
  run.event = "workflow_dispatch";
  assert.equal(await verifyPull(suites, ctx), "waiting");
  assert.ok(suites[0]);
  const manual = [{ ...suites[0], dispatch: { inputs: {} } }];
  assert.equal(await verifyPull(manual, ctx), "waiting");
  assert.equal(await verifyPull(manual, ctx), "passed");
  assert.equal(calls, 1);
  db.close();
});
