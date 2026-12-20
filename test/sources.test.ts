import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
  const shared = { ...rule, routes: ["web", "mobile"] };
  assert.ok(eligible(shared, item));
  const conflict = { ...item, labels: ["bot", "web", "mobile"] };
  assert.ok(!eligible(shared, conflict));
  assert.ok(!eligible({ ...shared, route: "mobile", readyOnly: true }, conflict));
  assert.ok(!eligible(shared, { ...conflict, delegate: "agent" }));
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
const settings: Policy = {
  ...repo,
  coordination: { graceMinutes: 0 },
  trackers: { qa: config },
  drafts: { qa: scope },
};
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
            : (extra?.(url, init) ??
              (url.includes("/branches?") || url.includes("/pulls?") ? [] : undefined));
    assert.notEqual(data, undefined, url);
    return data instanceof Response ? data : Response.json(data);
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
test("an unprojected Linear route pins one issue for intake and cancellation", async () => {
  const pageInfo = { hasNextPage: false };
  const row = {
    ...item,
    archivedAt: null,
    trashed: false,
    team: { id: "t", visibility: "private" },
    project: null as unknown,
    state: { id: "ready", type: "backlog" },
    labels: { nodes: [{ id: "bot" }], pageInfo },
  };
  const route = {
    ...config,
    kind: "linear" as const,
    scope: "t",
    project: "unprojected",
    issue: item.id,
    cancelAuthor: 7,
  };
  const source = tracker("linear", route, env, async (_, init) => {
    const { query, variables } = JSON.parse(String(init?.body));
    assert.equal(variables.issue, item.id);
    if (query.includes("Ready")) assert.match(query, /id:\s*\{eq:\s*\$issue/);
    return Response.json({
      data: { organization: { id: "workspace" }, issues: { nodes: [row], pageInfo }, issue: row },
    });
  });
  assert.equal((await source.list())[0]?.id, item.id);
  assert.equal(await source.untagged(item.id), false);
  await assert.rejects(source.untagged("other"));
  row.id = "other";
  await assert.rejects(source.list());
  row.id = item.id;
  row.project = { id: "release" };
  await assert.rejects(source.list());
  await assert.rejects(source.untagged(item.id));
  assert.throws(() => tracker("linear", { ...route, issue: undefined }, env, fetch));
});
test("an explicit draft target must match the one approved file", async () => {
  const db = new DatabaseSync(":memory:");
  const scoped = { ...settings, drafts: { qa: { ...scope, requireTarget: true } } };
  let calls = 0;
  const run = (description: string) =>
    reconcile(scoped, db, {
      request: fake({ ...item, description }),
      env,
      current: () => true,
      publish: async () => {
        calls++;
        return { url: "https://github.com/org/product/pull/1", tree: head };
      },
    });
  for (const text of ["lib.ts", "Target: other.ts", "Target: lib.ts\nTarget: other.ts"])
    assert.equal((await run(text))[0]?.action, "pending-draft");
  assert.equal(calls, 0);
  assert.equal((await run("Example\r\nTarget: lib.ts\r\n"))[0]?.action, "published");
  assert.equal(calls, 1);
  db.close();
});
test("worker identifies repeated candidates without exposing arbitrary errors", async () => {
  const { RepeatedCandidate } = await import("../src/drafts/workflow.ts");
  for (const repeated of [true, false]) {
    const db = new DatabaseSync(":memory:");
    const summary = await reconcile(settings, db, {
      request: fake({ ...item }),
      env,
      current: () => true,
      publish: async (options) => {
        if (repeated) {
          options.outcome?.({ result: "repeated-candidate", candidatesChecked: 1, phases: {} });
          throw new RepeatedCandidate();
        }
        throw new Error("Draft revision repeated a rejected candidate: private details");
      },
    });
    assert.equal(summary[0]?.action, "blocked");
    assert.equal(summary[0]?.reason, repeated ? "repeated-candidate" : undefined);
    assert.equal(summary[0]?.draftOutcome?.result, repeated ? "repeated-candidate" : undefined);
    assert.doesNotMatch(JSON.stringify(summary), /private details/);
    db.close();
  }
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
    sequenceNumber: 13,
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
  assert.equal((await plan.list())[0]?.identifier, "APP-13");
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
test("CI ignores unrelated activity and runs a red-to-green check", async () => {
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
  assert.equal((await github(repo, "read", request).ci(12, now)).length, 1);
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
  const device = {
    workflow: 99,
    paths: ["src/**"],
    jobs: ["device"],
    dispatch: { inputs: {} },
    evidence: true,
    capturePaths: ["src/ui/**"],
    captureInput: "show_fixture",
  };
  assert.deepEqual(choose([device], [{ filename: "src/util.ts" }]), [device]);
  assert.equal(
    choose([device], [{ filename: "src/util.ts", previous_filename: "src/ui/tab.ts" }])[0]?.capture,
    true,
  );
  assert.deepEqual(choose([device], [{ filename: "src/ui/tab.ts" }])[0]?.dispatch?.inputs, {
    show_fixture: "true",
  });
  for (const captureInput of ["candidate_sha", "", "bad name"]) {
    assert.throws(() => choose([{ ...device, captureInput }], [{ filename: "src/ui/tab.ts" }]));
  }
  assert.throws(() =>
    choose(
      [{ ...device, dispatch: { inputs: { show_fixture: "false" } } }],
      [{ filename: "src/ui/tab.ts" }],
    ),
  );
  assert.throws(() => choose([{ ...device, evidence: false }], [{ filename: "src/util.ts" }]));
  assert.throws(() => choose([{ ...device, capture: true }], [{ filename: "src/util.ts" }]));
  assert.deepEqual(choose(suites, [{ filename: "docs/a" }]), []);
});
test("verification waits for matching PR runs, rejects skipped jobs and dispatches once per head", async () => {
  const db = new DatabaseSync(":memory:");
  const tree = "c".repeat(40);
  const run = {
    id: 18,
    path: ".github/workflows/gate.yml",
    workflow_id: 5,
    run_attempt: 1,
    repository: { id: 1 },
    event: "pull_request",
    status: "completed",
    conclusion: "success",
    head_sha: head,
    pull_requests: [{ number: 12, base: { sha: head } }],
  };
  const job = { name: "device", head_sha: head, run_id: 18, run_attempt: 1, conclusion: "skipped" };
  const artifact = {
    id: 22,
    expired: false,
    name: `hexybot-evidence-${head}-2`,
    workflow_run: { id: 18, repository_id: 1, head_sha: head },
  };
  let artifacts = [artifact];
  let draft = false;
  let rerunDuringJobs = false;
  let gateMerged = false;
  let omitReceipt = false;
  let calls = 0;
  const request = fake(item, true, (url, init) => {
    if (url.endsWith("/pulls/12"))
      return {
        state: gateMerged ? "closed" : "open",
        merged: gateMerged,
        merge_commit_sha: "merged",
        draft,
        head: { sha: head, repo: { id: 1 } },
        base: { sha: head },
        changed_files: 1,
      };
    if (url.includes("/git/commits/")) return { tree: { sha: tree } };
    if (url.includes("/files?")) return [{ filename: "ios/app" }];
    if (url.includes("/runs?")) return { workflow_runs: [run] };
    if (url.includes("/jobs?")) {
      if (rerunDuringJobs) {
        run.run_attempt++;
        job.run_attempt = run.run_attempt;
      }
      return { jobs: [job] };
    }
    if (url.endsWith("/dispatches")) {
      calls++;
      assert.equal(new Headers(init?.headers).get("x-github-api-version"), "2026-03-10");
      assert.deepEqual(JSON.parse(String(init?.body)), {
        ref: "main",
        inputs: { candidate_sha: head },
      });
      return omitReceipt ? new Response(null, { status: 204 }) : { workflow_run_id: 18 };
    }
    if (url.includes("/runs/18/artifacts?")) return { total_count: artifacts.length, artifacts };
    if (url.endsWith("/runs/18")) return run;
  });
  const links: string[][] = [];
  const ctx = {
    db,
    repo,
    onEvidence: (urls: string[]) => links.push(urls),
    api: github(repo, "read", request),
    pr: 12,
    tree,
    env: { ...env, HEXYBOT_ACTIONS_WRITE: "fake" },
    request,
    authorize: async () => {},
  };
  assert.equal(await verifyPull(suites, ctx), "failed");
  draft = true;
  assert.equal(await verifyPull(suites, ctx), "waiting");
  run.conclusion = "skipped";
  assert.equal(await verifyPull(suites, ctx), "failed");
  assert.ok(suites[0]);
  const readyGate = [{ ...suites[0], deferSkippedDraftRun: true }];
  assert.equal(await verifyPull(readyGate, ctx), "waiting");
  const deferred: string[] = [];
  const observedDraft = {
    ...ctx,
    onEvidence: undefined,
    onSkippedDraft: (sha: string, parent: unknown, attempt: string) => {
      assert.equal(sha, head);
      assert.equal(parent, head);
      deferred.push(attempt);
    },
  };
  const withEvidence = [{ ...suites[0], deferSkippedDraftRun: true, evidence: true }];
  assert.equal(await verifyPull(readyGate, observedDraft), "waiting");
  assert.deepEqual(deferred, []);
  assert.equal(await verifyPull(withEvidence, observedDraft), "waiting");
  assert.deepEqual(deferred, ["https://github.com/org/product/actions/runs/18/attempts/1"]);
  deferred.length = 0;
  job.run_attempt = 2;
  assert.equal(await verifyPull(withEvidence, observedDraft), "failed");
  job.run_attempt = 1;
  assert.equal(
    await verifyPull([{ ...suites[0], jobs: ["absent"], deferSkippedDraftRun: true }], ctx),
    "failed",
  );
  job.conclusion = "failure";
  assert.equal(await verifyPull(readyGate, ctx), "failed");
  job.conclusion = "skipped";
  run.conclusion = "failure";
  assert.equal(await verifyPull(readyGate, ctx), "failed");
  draft = false;
  run.conclusion = "skipped";
  assert.equal(await verifyPull(readyGate, ctx), "failed");
  assert.equal(await verifyPull(withEvidence, observedDraft), "failed");
  assert.deepEqual(deferred, []);
  run.conclusion = "success";
  job.conclusion = "success";
  assert.equal(await verifyPull(suites, ctx), "passed");
  assert.deepEqual(links.flat(), []);
  assert.ok(suites[0]);
  const evidenceSuite = [{ ...suites[0], evidence: true }];
  assert.equal(await verifyPull(evidenceSuite, ctx), "passed");
  assert.deepEqual(links.at(-1), [`https://github.com/${repo.repo}/actions/runs/18/attempts/1`]);
  const next = "d".repeat(40);
  const advanced = {
    ...ctx,
    verifiedAdvance: {
      head,
      previous: ["b".repeat(40), head],
      next,
      path: ".github/workflows/device.yml",
    },
  };
  assert.equal(await verifyPull(evidenceSuite, advanced), "passed");
  const dependencies = {
    ...advanced,
    verifiedAdvance: { ...advanced.verifiedAdvance, requireCurrentGate: true },
  };
  assert.equal(await verifyPull(evidenceSuite, dependencies), "waiting");
  gateMerged = true;
  const mergedCtx = { ...advanced, merged: { sha: head, base: next, commit: "merged" } };
  assert.equal(await verifyPull(evidenceSuite, mergedCtx), "passed");
  run.path = ".github/workflows/gate.yml@main";
  assert.equal(await verifyPull(evidenceSuite, mergedCtx), "passed");
  run.path = ".github/workflows/gate.yaml@refs/heads/release";
  assert.equal(await verifyPull(evidenceSuite, mergedCtx), "passed");
  for (const path of [
    ".github/workflows/gate.yml@",
    ".github/workflows/gate.yml@bad ref",
    ".github/workflows/device.yml@main",
  ]) {
    run.path = path;
    assert.equal(await verifyPull(evidenceSuite, mergedCtx), "waiting");
  }
  run.path = advanced.verifiedAdvance.path;
  assert.equal(await verifyPull(evidenceSuite, mergedCtx), "waiting");
  run.path = ".github/workflows/gate.yml";
  run.pull_requests = [{ number: 12, base: { sha: "e".repeat(40) } }];
  assert.equal(await verifyPull(evidenceSuite, mergedCtx), "waiting");
  run.pull_requests = [{ number: 12, base: { sha: head } }];
  gateMerged = false;
  rerunDuringJobs = true;
  assert.equal(await verifyPull(evidenceSuite, ctx), "waiting");
  assert.deepEqual(links.at(-1), []);
  rerunDuringJobs = false;
  assert.equal(await verifyPull(evidenceSuite, ctx), "passed");
  assert.deepEqual(links.at(-1), [`https://github.com/${repo.repo}/actions/runs/18/attempts/2`]);
  const observed = run.pull_requests[0];
  assert.ok(observed);
  observed.base.sha = "f".repeat(40);
  assert.equal(await verifyPull(evidenceSuite, ctx), "waiting");
  assert.deepEqual(links.at(-1), []);
  observed.base.sha = head;
  run.event = "workflow_dispatch";
  assert.equal(await verifyPull(suites, ctx), "waiting");
  assert.ok(suites[0]);
  const manual = [{ ...suites[0], dispatch: { inputs: {} } }];
  assert.equal(await verifyPull(manual, ctx), "waiting");
  assert.equal(await verifyPull(manual, ctx), "failed");
  Object.assign(run, { run_attempt: 2 });
  Object.assign(job, {
    run_attempt: 2,
    steps: [{ name: `HexyBot verified ${head} attempt 2`, conclusion: "success" }],
  });
  assert.equal(await verifyPull(manual, ctx), "passed");
  assert.ok(manual[0]);
  assert.equal(await verifyPull([{ ...manual[0], evidence: true }], ctx), "passed");
  assert.equal(calls, 1);
  const capture = [{ ...manual[0], evidence: true, capture: true }];
  assert.equal(await verifyPull(capture, ctx), "passed");
  assert.deepEqual(links.at(-1), [
    "https://github.com/org/product/actions/runs/18/attempts/2",
    "https://github.com/org/product/actions/runs/18/artifacts/22",
  ]);
  for (artifacts of [
    [],
    [artifact, artifact],
    [{ ...artifact, expired: true }],
    [{ ...artifact, name: `hexybot-evidence-${head}-1` }],
    [{ ...artifact, workflow_run: { ...artifact.workflow_run, repository_id: 2 } }],
  ]) {
    assert.equal(await verifyPull(capture, ctx), "passed");
    assert.deepEqual(links.at(-1), ["https://github.com/org/product/actions/runs/18/attempts/2"]);
  }
  assert.equal(calls, 1);
  run.head_sha = "f".repeat(40);
  assert.equal(await verifyPull(manual, ctx), "dispatch-ref-changed");
  const missing = new DatabaseSync(":memory:");
  omitReceipt = true;
  assert.equal(await verifyPull(manual, { ...ctx, db: missing }), "dispatch-uncertain");
  assert.equal(await verifyPull(manual, { ...ctx, db: missing }), "dispatch-uncertain");
  assert.equal(calls, 2);
  missing.close();
  db.close();
});

test("a linked PR appearing during verification pauses writes and survives restart", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "hexybot-coordination-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "worker.sqlite");
  let db = new DatabaseSync(path);
  let now = 1000,
    writes = 0;
  const pulls: unknown[] = [];
  const request = fake(item, true, (url) =>
    url.includes("/pulls?") ? pulls : url.includes("/branches?") ? [] : undefined,
  );
  const run = () =>
    reconcile({ ...settings, coordination: {} }, db, {
      env,
      request,
      now: () => now,
      current: () => true,
      publish: async (options) => {
        pulls.push({
          number: 7,
          state: "open",
          head: { ref: "fix/qa1", sha: head, repo: { id: 1 } },
          base: { ref: "main" },
        });
        await options.authorize();
        writes++;
        return { url: "bad", tree: head };
      },
    });
  assert.equal((await run())[0]?.action, "waiting-grace");
  now += 900000;
  assert.equal((await run())[0]?.action, "watching");
  assert.equal(writes, 0);
  db.close();
  db = new DatabaseSync(path);
  assert.equal((await run())[0]?.action, "watching");
  now += 86400000;
  assert.equal((await run())[0]?.action, "needs-owner");
  assert.equal((await run())[0]?.action, "watching");
  db.close();
});

function collision() {
  const db = new DatabaseSync(":memory:");
  const row = { ...item };
  const competing = {
    number: 7,
    state: "open",
    head: { ref: "fix/qa1", sha: "b".repeat(40), repo: { id: 1 } },
    base: { ref: "main" },
  };
  const data = {
    now: 1000,
    writes: 0,
    probes: 0,
    passed: false,
    notifications: 0,
    merged: false,
    pulls: [competing],
    branches: [] as { name: string; commit: { sha: string } }[],
    files: ["lib.ts"],
    broken: false,
    rule: {} as { handoff?: string; claim?: string; stop?: boolean },
  };
  const request = fake(row, true, (url, init) => {
    if (url.includes("/branches?")) return data.broken ? {} : data.branches;
    if (url.includes("/pulls?")) return data.pulls;
    if (url.endsWith("/pulls/7")) return { ...competing, state: "closed", merged: data.merged };
    if (url.includes("/compare/")) return { files: data.files.map((filename) => ({ filename })) };
    if (url === "https://notify.test/") {
      data.notifications++;
      assert.doesNotMatch(String(init?.body), /Incorrect result|Expected three|handoff":/);
      return {};
    }
  });
  const run = (mode: "observe" | "enforce" = "enforce", scheduled = false) =>
    reconcile(
      {
        ...settings,
        drafts: { qa: { ...scope, regression: ["probe"] } },
        coordination: {
          mode,
          graceMinutes: 0,
          notifyEnv: "NOTICE",
          tickets: { qa: { qa1: data.rule } },
        },
      },
      db,
      {
        request,
        env: { ...env, NOTICE: "https://notify.test/" },
        now: () => data.now,
        scheduled,
        current: () => true,
        probe: async () => {
          data.probes++;
          return data.passed;
        },
        publish: async (options) => {
          await options.authorize();
          data.writes++;
          return { url: "https://github.com/org/product/pull/1", tree: head };
        },
      },
    ).then((rows) => rows[0]);
  return { db, row, data, run, competing };
}
test("automatic holds spend nothing and handoff is scoped to the competing head and ticket", async () => {
  const { db, row, data, run, competing } = collision();
  const paused = await run();
  assert.equal(paused?.action, "watching");
  assert.equal(db.prepare("SELECT * FROM source_budget").all().length, 0);
  assert.equal(db.prepare("SELECT * FROM source_jobs").all().length, 0);
  data.rule.handoff = paused?.handoff;
  competing.head.sha = "c".repeat(40);
  const changed = await run();
  assert.equal(changed?.action, "watching");
  data.rule.handoff = changed?.handoff;
  row.updatedAt = "v2";
  const retag = await run();
  assert.equal(retag?.action, "watching");
  data.rule.handoff = retag?.handoff;
  assert.equal((await run())?.action, "published");
  assert.equal(data.writes, 1);
  db.close();
});
test("a merged fix needs target evidence, closed work needs a handoff and only alerts once", async () => {
  for (const merged of [true, false])
    for (const passed of [false, true]) {
      const { db, data, run } = collision();
      await run();
      data.pulls = [];
      data.merged = merged;
      data.passed = passed;
      const resolved = merged && passed;
      assert.equal((await run())?.action, resolved ? "resolved" : "needs-owner");
      assert.equal((await run())?.action, resolved ? "resolved" : "watching");
      assert.equal(data.notifications, resolved ? 0 : 1);
      assert.equal(data.probes, merged ? 1 : 0);
      assert.equal(data.writes, 0);
      db.close();
    }
});
test("only exact ticket branches with overlapping files keep a hold", async () => {
  const { db, data, run } = collision();
  data.pulls = [];
  data.branches = [{ name: "fix/qa1-detail", commit: { sha: "c".repeat(40) } }];
  data.files = ["other.ts"];
  assert.equal((await run())?.action, "checking-overlap");
  data.now += 900000;
  assert.equal((await run("observe"))?.action, "would-draft");
  data.files = ["lib.ts"];
  assert.equal((await run())?.action, "watching");
  data.branches = [];
  assert.equal((await run())?.action, "needs-owner");
  assert.equal(data.writes, 0);
  db.close();
});
test("broken ownership reads back off, stop prevents work and unrelated commits do not hold", async () => {
  const { db, data, run } = collision();
  data.pulls = [];
  data.broken = true;
  assert.equal((await run())?.action, "ownership-unavailable");
  data.broken = false;
  assert.equal((await run("enforce", true))?.action, "ownership-unavailable");
  data.rule.stop = true;
  assert.equal((await run())?.action, "stopped");
  data.rule.stop = false;
  data.branches = [{ name: "fix/qa12", commit: { sha: "c".repeat(40) } }];
  assert.equal((await run("observe"))?.action, "would-draft");
  assert.equal(data.writes, 0);
  assert.equal((await run())?.action, "published");
  db.close();
});
test("an unexpected push after branch creation suspends publication even for the same account", async () => {
  const db = new DatabaseSync(":memory:");
  const branches: { name: string; commit: { sha: string } }[] = [];
  const request = fake(item, true, (url) => (url.includes("/branches?") ? branches : []));
  const run = () =>
    reconcile(settings, db, {
      env,
      request,
      current: () => true,
      publish: async (options) => {
        options.recordCommit?.(head);
        branches.push({ name: `hexybot/draft-${options.taskId}`, commit: { sha: head } });
        await options.authorize();
        if (branches[0]) branches[0].commit.sha = "c".repeat(40);
        await options.authorize();
        return { url: "bad", tree: head };
      },
    });
  assert.equal((await run())[0]?.reason, "draft-changed");
  assert.equal((await run())[0]?.handoff, undefined);
  db.close();
});
test("an assigned ticket stays held on release without starving the next ticket", async () => {
  const db = new DatabaseSync(":memory:");
  const first = { ...item, assignee: "other" as string | null };
  const githubRead = fake(item);
  const request: typeof fetch = async (input, init) =>
    String(input) === config.endpoint
      ? Response.json({
          tenant: config.tenant,
          project: config.project,
          complete: true,
          items: [first, { ...item, id: "qa2" }],
        })
      : githubRead(input, init);
  const run = () =>
    reconcile(settings, db, {
      env,
      request,
      current: () => true,
      publish: async () => ({ url: "ok", tree: head }),
    });
  assert.deepEqual(
    (await run()).map((x) => x.action),
    ["watching", "published"],
  );
  first.assignee = null;
  assert.equal((await run())[0]?.action, "needs-owner");
  db.close();
});

test("an ignored trigger revokes the grace decision and a new trigger waits again", async () => {
  const db = new DatabaseSync(":memory:");
  const row = { ...item };
  let now = 1000;
  const run = () =>
    reconcile({ ...settings, coordination: {} }, db, {
      request: fake(row),
      env,
      now: () => now,
      current: () => true,
      publish: async () => ({ url: "ok", tree: head }),
    });
  assert.equal((await run())[0]?.action, "waiting-grace");
  row.labels = ["bot", "skip"];
  assert.deepEqual(await run(), []);
  now += 900000;
  row.labels = ["bot"];
  assert.equal((await run())[0]?.action, "waiting-grace");
  assert.equal(db.prepare("SELECT * FROM source_jobs").all().length, 0);
  db.close();
});
test("independent tenants and racing scans do not share grants or duplicate publication", async () => {
  const db = new DatabaseSync(":memory:");
  let writes = 0;
  const run = (tenant: string, claim?: string) =>
    reconcile(
      {
        ...settings,
        trackers: { qa: { ...config, tenant } },
        coordination: { graceMinutes: 0, tickets: { qa: { qa1: { claim } } } },
      },
      db,
      {
        request: async (input, init) =>
          String(input) === config.endpoint
            ? Response.json({ tenant, project: config.project, complete: true, items: [item] })
            : fake(item)(input, init),
        env,
        current: () => true,
        publish: async (options) => {
          await options.authorize();
          writes++;
          return { url: "ok", tree: head };
        },
      },
    );
  assert.equal((await run("one", "agent"))[0]?.action, "watching");
  await Promise.all([run("two"), run("two")]);
  assert.equal(writes, 1);
  assert.equal((await run("one"))[0]?.action, "needs-owner");
  assert.equal(db.prepare("SELECT * FROM ownership").all().length, 2);
  db.close();
});
test("lost publication responses reconcile the recorded head and hold on a later push", async () => {
  const db = new DatabaseSync(":memory:");
  const branches: { name: string; commit: { sha: string } }[] = [];
  let now = 1000,
    attempts = 0;
  const request = fake(item, true, (url) => (url.includes("/branches?") ? branches : []));
  const run = () =>
    reconcile(settings, db, {
      env,
      request,
      now: () => now,
      current: () => true,
      publish: async (options) => {
        attempts++;
        if (!branches.length) {
          options.recordCommit?.(head);
          branches.push({ name: `hexybot/draft-${options.taskId}`, commit: { sha: head } });
          throw new Error("lost response");
        }
        await options.authorize();
        return { url: "https://github.com/org/product/pull/1", tree: head };
      },
    });
  assert.equal((await run())[0]?.action, "blocked");
  now += 900000;
  assert.equal((await run())[0]?.action, "published");
  assert.ok(branches[0]);
  branches[0].commit.sha = "c".repeat(40);
  assert.equal((await run())[0]?.reason, "draft-changed");
  assert.equal(attempts, 2);
  db.close();
});

test("long generation aborts on takeover without waiting for a provider response", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const db = new DatabaseSync(":memory:");
  const pulls: unknown[] = [];
  const githubRead = fake(item, true, (url) => (url.includes("/pulls?") ? pulls : []));
  let cancelled = false;
  const request: typeof fetch = async (input, init) => {
    if (!String(input).includes("api.commandcode.ai")) return githubRead(input, init);
    const signal = init?.signal;
    assert.ok(signal);
    pulls.push({
      number: 2,
      state: "open",
      head: { ref: "fix/qa1", repo: { id: 1 }, sha: head },
      base: { ref: "main" },
    });
    const stopped = new Promise<Response>((_, reject) =>
      signal.addEventListener("abort", () => {
        cancelled = true;
        reject(new Error("cancelled"));
      }),
    );
    t.mock.timers.tick(30000);
    return Promise.race([
      stopped,
      new Promise<Response>((_, reject) => setImmediate(() => reject(new Error("still waiting")))),
    ]);
  };
  const result = await reconcile(settings, db, {
    env,
    request,
    current: () => true,
    publish: async (options) => {
      await options.engine("synthetic", "{}", options.signal);
      return { url: "bad", tree: head };
    },
  });
  assert.equal(cancelled, true);
  assert.equal(result[0]?.action, "watching");
  db.close();
});

test("a direct fix during grace is verified on the current target before reserving a draft", async () => {
  const db = new DatabaseSync(":memory:");
  let now = 1000,
    base = head;
  const read = fake(item);
  const request: typeof fetch = async (input, init) =>
    String(input).endsWith("/commits/main") ? Response.json({ sha: base }) : read(input, init);
  const run = () =>
    reconcile(
      { ...settings, coordination: {}, drafts: { qa: { ...scope, regression: ["probe"] } } },
      db,
      {
        env,
        request,
        current: () => true,
        now: () => now,
        probe: async (options) => {
          assert.equal(options.base, base);
          return true;
        },
        publish: async () => {
          throw new Error("unexpected draft");
        },
      },
    );
  assert.equal((await run())[0]?.action, "waiting-grace");
  now += 900000;
  base = "c".repeat(40);
  assert.equal((await run())[0]?.action, "resolved");
  assert.equal(db.prepare("SELECT * FROM source_budget").all().length, 0);
  db.close();
});

test("observe mode blocks maintenance effects and follows published verification after recovery", async () => {
  const db = new DatabaseSync(":memory:");
  let failed = true,
    writes = 0,
    done = false;
  const completedRun = {
    event: "pull_request",
    id: 9,
    workflow_id: 5,
    head_sha: head,
    pull_requests: [{ number: 8, base: { sha: head } }],
    repository: { id: 1 },
    status: "completed",
    conclusion: "success",
    run_attempt: 1,
  };
  const request = fake(item, true, (url) => {
    if (url.includes("actions/runs?"))
      return {
        workflow_runs: failed
          ? [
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
                updated_at: "2024-01-01",
              },
            ]
          : [],
      };
    if (url.endsWith("/pulls/8"))
      return {
        state: "open",
        head: { repo: { id: 1 }, sha: head },
        base: { sha: head },
        changed_files: 1,
      };
    if (url.includes("/git/commits/")) return { tree: { sha: head } };
    if (url.includes("/files?")) return [{ filename: "ios/app" }];
    if (url.includes("/runs?")) return { workflow_runs: done ? [completedRun] : [] };
    if (url.endsWith("/runs/9")) return completedRun;
    if (url.includes("/jobs?"))
      return {
        jobs: [
          { name: "device", run_id: 9, head_sha: head, conclusion: "success", run_attempt: 1 },
        ],
      };
  });
  const run = (mode: "observe" | "enforce", evidence?: boolean) =>
    reconcile(
      {
        ...repo,
        coordination: { mode },
        maintenance: ["ci"],
        drafts: { ci: scope },
        verification: evidence ? suites.map((suite) => ({ ...suite, evidence })) : suites,
      },
      db,
      {
        env,
        request,
        current: () => true,
        publish: async () => {
          writes++;
          return { tree: head, url: "https://github.com/org/product/pull/8" };
        },
      },
    );
  await run("observe");
  assert.equal(writes, 0);
  assert.equal((await run("enforce")).at(-1)?.action, "verification-waiting");
  failed = false;
  done = true;
  const verified = (await run("enforce", true)).at(-1);
  assert.equal(verified?.action, "verification-passed");
  assert.deepEqual(verified && "evidence" in verified && verified.evidence, [
    "https://github.com/org/product/actions/runs/9/attempts/1",
  ]);
  assert.equal(writes, 1);
  db.close();
});

test("private QA delivery retries with a stable idempotency key without publishing again", async () => {
  const db = new DatabaseSync(":memory:");
  let writes = 0;
  const keys: string[] = [];
  const reports: string[] = [];
  const request = fake(item, true, (url, init) => {
    if (url.endsWith("/status")) {
      keys.push(new Headers(init?.headers).get("idempotency-key") ?? "");
      reports.push(JSON.parse(String(init?.body)).body);
      if (keys.length === 1) throw new Error("timeout");
      return {};
    }
  });
  const run = () =>
    reconcile({ ...settings, trackers: { qa: { ...config, writeEnv: "READ" } } }, db, {
      request,
      env,
      current: () => true,
      publish: async () => {
        writes++;
        return { url: "https://github.com/org/product/pull/9", tree: head };
      },
    });
  await run();
  await run();
  await run();
  assert.equal(keys.length, 2);
  assert.ok(keys[0] && keys[0] === keys[1]);
  assert.match(reports[0] ?? "", /HexyBot · Draft ready for review[\s\S]*maintainer.*required CI/i);
  assert.equal(writes, 1);
  db.close();
});

test("secret paging keeps the trusted endpoint and hides every value", async () => {
  const api = github(repo, "read", async (input) => {
    const url = new URL(String(input));
    assert.equal(url.origin, "https://api.github.com");
    assert.equal(url.searchParams.get("hide_secret"), "true");
    const more = !url.searchParams.has("after");
    return Response.json([{ number: more ? 1 : 2, state: "open", secret: "never expose" }], {
      headers: more ? { link: '<https://untrusted.test/?after=abc>; rel="next"' } : {},
    });
  });
  const list = await api.alerts("secrets");
  assert.equal(list.length, 2);
  assert.doesNotMatch(JSON.stringify(list), /never expose/);
});

test("QA state handoff checks Linear team and in-progress status, and Plan project", async () => {
  let type = "completed",
    team = "other",
    writes = 0;
  const linear = tracker(
    "inbox",
    { ...config, kind: "linear", scope: "team", qaState: "testing", writeEnv: "WRITE" },
    { ...env, WRITE: "write" },
    async (_, init) => {
      const body = JSON.parse(String(init?.body));
      if (body.query.includes("issueUpdate")) {
        writes++;
        assert.deepEqual(body.variables, { issue: "abc", state: "testing" });
        return Response.json({
          data: { issueUpdate: { success: true, issue: { id: "abc", state: { id: "testing" } } } },
        });
      }
      return Response.json({
        data: {
          organization: { id: "workspace" },
          workflowState: { id: "testing", type, team: { id: team } },
        },
      });
    },
  );
  await assert.rejects(linear.handoff("abc", async () => {}));
  type = "started";
  await assert.rejects(linear.handoff("abc", async () => {}));
  assert.equal(writes, 0);
  team = "team";
  await linear.handoff("abc", async () => {});
  assert.equal(writes, 1);
  const plan = tracker(
    "plan",
    { ...config, kind: "itsaplan", project: "42", state: "1", qaState: "7", writeEnv: "WRITE" },
    { ...env, WRITE: "write" },
    async (url, init) => {
      if (String(url).endsWith("/projects/workspace"))
        return Response.json({ project: { id: 42 }, columns: [{ id: 7, stateType: type }] });
      assert.ok(String(url).endsWith("/issues/5"));
      assert.equal(init?.method, "PATCH");
      assert.deepEqual(JSON.parse(String(init.body)), { columnId: 7 });
      return Response.json({ id: 5, projectId: 42, columnId: 7 });
    },
  );
  type = "completed";
  await assert.rejects(plan.handoff("5", async () => {}));
  type = "started";
  await plan.handoff("5", async () => {});
  assert.throws(() => tracker("qa", { ...config, qaState: "done" }, env, fetch));
});

test("scheduled and manual CI require an explicit workflow binding and yield to later attempts", async () => {
  const now = Date.now();
  const run = {
    id: 1,
    workflow_id: 27,
    head_repository: { id: 1 },
    head_branch: "main",
    head_sha: head,
    run_number: 9,
    run_attempt: 1,
    event: "schedule",
    status: "completed",
    conclusion: "failure",
    updated_at: new Date(now - 43200000).toISOString(),
  };
  const runs = [run, { ...run, id: 3, workflow_id: 28, event: "workflow_dispatch" }];
  const api = github(
    repo,
    "read",
    fake(item, true, (url) => (url.includes("actions/runs") ? { workflow_runs: runs } : [])),
  );
  assert.deepEqual(await api.ci(12, now), []);
  const policy = [{ workflow: 27, events: ["schedule", "workflow_dispatch"] as const }];
  assert.deepEqual(
    (await api.ci(12, now, policy)).map((t) => t.id),
    ["27"],
  );
  runs.push({ ...run, id: 2, run_number: 10, event: "workflow_dispatch", conclusion: "success" });
  assert.deepEqual(await api.ci(12, now, policy), []);
  runs.pop();
  runs.push({ ...run, run_attempt: 2, conclusion: "success" });
  assert.deepEqual(await api.ci(12, now, policy), []);
  await assert.rejects(api.ci(12, now, []));
});

test("installation databases reject client or repository changes before sending credentials", async () => {
  const db = new DatabaseSync(":memory:");
  let calls = 0;
  const run = (policy: Policy) =>
    reconcile(policy, db, {
      env,
      request: async (...args) => {
        calls++;
        return fake(item)(...args);
      },
      current: () => true,
    });
  assert.deepEqual(await run({ ...repo, paused: true }), [{ source: "worker", action: "paused" }]);
  assert.equal(calls, 0);
  await run({ ...repo, installation: "client-one" });
  calls = 0;
  await assert.rejects(run({ ...repo, installation: "client-two" }));
  await assert.rejects(run({ ...repo, repoId: 2, installation: "client-one" }));
  assert.equal(calls, 0);
  db.close();
});

test("unscoped security alerts escalate privately and repeat only after the configured interval", async () => {
  const db = new DatabaseSync(":memory:");
  let now = 12345;
  const sent: string[] = [];
  const request = fake(item, true, (url, init) => {
    if (url === "https://incident.test/") {
      sent.push(String(init?.body));
      return {};
    }
    return [
      {
        number: 7,
        state: "open",
        security_advisory: { severity: "critical" },
        security_vulnerability: {
          package: { name: "hidden-package" },
          first_patched_version: { identifier: "2" },
        },
      },
    ];
  });
  const run = () =>
    reconcile(
      { ...repo, maintenance: ["dependencies"], notifyEnv: "ALERT", reminderHours: 24 },
      db,
      {
        env: { ...env, ALERT: "https://incident.test/" },
        request,
        now: () => now,
        current: () => true,
      },
    );
  await run();
  assert.equal(sent.length, 1);
  now += 86400000 - 1;
  await run();
  assert.equal(sent.length, 1);
  now++;
  await run();
  await run();
  assert.equal(sent.length, 2);
  assert.doesNotMatch(sent.join(""), /hidden-package/);
  assert.match(sent[0] ?? "", /private-review/);
  db.close();
});

test("routing, trigger, ignore and disclosure always use separate label IDs", () => {
  for (const kind of ["linear", "itsaplan", "qa"] as const) {
    for (const override of [
      { label: config.ignore },
      { route: config.label },
      { route: config.ignore },
      { route: "web", publicLabel: "web" },
      { publicLabel: config.label },
    ])
      assert.throws(() => tracker("inbox", { ...config, kind, ...override }, env, fetch));
  }
});

function linearHandoff(t: import("node:test").TestContext, loseCreate = false) {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  const pageInfo = { hasNextPage: false };
  const row = {
    ...item,
    archivedAt: null,
    trashed: false,
    team: { id: "team", visibility: "private" },
    project: { id: "product" },
    state: { id: "ready", type: "unstarted" },
    labels: { nodes: [{ id: "bot" }], pageInfo },
  };
  const writes: string[] = [];
  const url = "https://github.com/org/product/pull/8";
  const scenario = { stage: "waiting", failEdit: false, creates: 0 };
  let moves = 0;
  const request = fake(item, true, (path, init) => {
    const { stage, failEdit } = scenario;
    if (path === "https://api.linear.app/graphql") {
      const { query, variables } = JSON.parse(String(init?.body));
      if (query.includes("query Ready"))
        return {
          data: { organization: { id: config.tenant }, issues: { nodes: [row], pageInfo } },
        };
      if (query.includes("query Target"))
        return {
          data: {
            organization: { id: config.tenant },
            workflowState: { id: "qa", type: "started", team: { id: "team" } },
          },
        };
      if (query.includes("mutation Handoff")) {
        moves++;
        return {
          data: { issueUpdate: { success: true, issue: { id: row.id, state: { id: "qa" } } } },
        };
      }
      if (query.includes("commentCreate")) scenario.creates++;
      if (failEdit) throw Error("comment unavailable");
      const method = writes.length ? "commentUpdate" : "commentCreate";
      assert.ok(query.includes(method));
      if (writes.length) assert.equal(variables.comment, "receipt");
      else assert.equal(variables.issue, row.id);
      writes.push(variables.body);
      if (loseCreate && method === "commentCreate") throw Error("lost acknowledgement");
      return {
        data: { [method]: { success: true, comment: { id: "receipt", issue: { id: row.id } } } },
      };
    }
    if (path.endsWith("/pulls/8")) {
      if (stage === "unavailable") throw Error("private provider error");
      if (stage === "closed" || stage === "merged")
        return { state: "closed", merged: stage === "merged" };
      return {
        state: "open",
        head: { repo: { id: 1 }, sha: head },
        base: { sha: head },
        changed_files: 1,
      };
    }
    if (path.includes("/git/commits/")) return { tree: { sha: head } };
    if (path.includes("/files?")) return [{ filename: stage === "unmapped" ? "other" : "lib.ts" }];
    if (path.includes("/runs?"))
      return {
        workflow_runs:
          stage === "waiting"
            ? []
            : [
                {
                  id: 9,
                  workflow_id: 4,
                  repository: { id: 1 },
                  event: "pull_request",
                  head_sha: head,
                  pull_requests: [{ number: 8, base: { sha: head } }],
                  run_number: 1,
                  status: "completed",
                  conclusion: stage,
                },
              ],
      };
    if (path.includes("/jobs?"))
      return { jobs: [{ name: "unit", run_id: 9, head_sha: head, conclusion: "success" }] };
  });
  const run = () =>
    reconcile(
      {
        ...settings,
        trackers: {
          qa: {
            ...config,
            kind: "linear",
            scope: "team",
            qaState: "qa",
            statusComment: true,
            writeEnv: "WRITE",
          },
        },
        verification: [{ workflow: 4, paths: ["lib.ts"], jobs: ["unit"] }],
      },
      db,
      {
        request,
        env: { ...env, WRITE: "writer" },
        current: () => true,
        publish: async () => ({ url, tree: head }),
      },
    );
  return { db, writes, url, row, run, scenario, moves: () => moves };
}

test("a lost first comment holds QA until the operator reconciles its receipt", async (t) => {
  const { db, writes, run, scenario, moves } = linearHandoff(t, true);
  scenario.stage = "success";
  for (let poll = 0; poll < 2; poll++) {
    const result = await run();
    assert.ok(result.some((s) => s.action === "verification-passed"));
    if (!poll) assert.ok(result.some((s) => s.reason === "missing-comment-receipt"));
    assert.ok(
      result.some(
        (s) => s.action === "status-unconfirmed" && s.reason === "qa-held-missing-comment-receipt",
      ),
    );
    assert.equal(moves(), 0);
    assert.equal(writes.length, 1);
    assert.doesNotMatch(JSON.stringify(result), /lost acknowledgement/);
  }
  // Simulate an operator restoring the verified original receipt in this test database.
  assert.equal(
    db.prepare("UPDATE source_comments SET comment='receipt' WHERE comment IS NULL").run().changes,
    1,
  );
  scenario.stage = "failure";
  await run();
  assert.equal(moves(), 0);
  assert.match(writes[1] ?? "", /Checks failed/);
  scenario.stage = "success";
  await run();
  await run();
  assert.equal(moves(), 1);
  assert.equal(scenario.creates, 1);
  assert.equal(writes.length, 3);
  assert.match(writes[2] ?? "", /Ready for QA/);
});

test("Linear replaces stale progress with a scoped handoff through failed, passing and unavailable checks", async (t) => {
  const { writes, url, row, run, scenario, moves } = linearHandoff(t);
  await run();
  assert.match(writes[0] ?? "", /Work started/);
  assert.match(writes[1] ?? "", /Waiting for checks/);
  await run();
  assert.equal(writes.length, 2);
  for (const [state, expected] of [
    ["failure", /Checks failed[\s\S]*author.*job/i],
    ["success", /Ready for QA[\s\S]*QA.*retest/i],
    ["unavailable", /Verification blocked[\s\S]*operator/i],
    ["unmapped", /Verification blocked[\s\S]*paths/i],
    ["closed", /closed without merging[\s\S]*owner/i],
    ["merged", /PR merged[\s\S]*QA/i],
  ] as const) {
    scenario.stage = state;
    if (state === "success") {
      scenario.failEdit = true;
      assert.ok(
        (await run()).some((s) => s.action === "status-unconfirmed" && s.reason === undefined),
      );
      assert.equal(moves(), 0);
      scenario.failEdit = false;
    }
    await run();
    const body = writes.at(-1) ?? "";
    assert.match(body, expected);
    assert.deepEqual(
      body.split("\n").filter((line) => line.startsWith("Pull request")),
      [`Pull request · ${url}`],
    );
    if (state !== "success") assert.doesNotMatch(body, /ready for QA/i);
  }
  assert.doesNotMatch(writes.join(""), /Incorrect result|private provider error|Expected three/);
  assert.equal(moves(), 1);
  const count = writes.length;
  row.description = "Different private request";
  scenario.stage = "unavailable";
  await run();
  assert.equal(writes.length, count);
});

test("only a verified workflow handoff claims QA readiness", async () => {
  const { trackerText } = await import("../src/sources/status.ts");
  const url = "https://github.com/org/product/pull/3";
  assert.match(trackerText("passed", url), /Ready for QA[\s\S]*Configured workflow checks passed/);
  assert.doesNotMatch(trackerText("draft", url), /ready for QA/i);
  assert.match(trackerText("draft", url), /confirm.*CI/i);
});

test("Plan keeps one status comment through retries, timestamp changes and replay", async () => {
  const db = new DatabaseSync(":memory:");
  const binding: Tracker = {
    ...config,
    kind: "itsaplan",
    tenant: "APP",
    project: "42",
    state: "7",
    label: "3",
    ignore: "4",
    route: "5",
    statusComment: true,
    writeEnv: "WRITE",
  };
  const row = {
    ...item,
    id: 5,
    projectId: 42,
    sequenceNumber: 13,
    columnId: 7,
    archivedAt: null,
    shareToken: null,
    labelIds: [3, 5],
    assigneeUserId: null,
    delegateUserId: null,
  };
  const writes: string[] = [];
  let calls = 0,
    now = Date.now();
  const run = (mode: "observe" | "enforce" = "enforce") =>
    reconcile(
      { ...settings, trackers: { qa: binding }, coordination: { graceMinutes: 0, mode } },
      db,
      {
        env: { ...env, WRITE: "writer" },
        current: () => true,
        now: () => now,
        request: fake(item, true, (url, init) => {
          const h = new Headers(init?.headers);
          if (url.includes("/branches?") || url.includes("/pulls?")) return [];
          if (!url.startsWith(binding.endpoint as string)) return;
          assert.equal(h.get("authorization"), null);
          if (init?.method === "GET") {
            assert.equal(h.get("x-api-key"), "fake-read");
            return url.includes("/projects/") ? [{ id: 5 }] : row;
          }
          assert.equal(h.get("x-api-key"), "writer");
          assert.equal(init?.method, writes.length ? "PATCH" : "POST");
          assert.ok(url.endsWith(writes.length ? "/comments/88" : "/issues/5/comments"));
          writes.push(JSON.parse(String(init?.body)).body);
          row.updatedAt = String(writes.length);
          return { id: 88, issueId: 5, kind: "comment" };
        }),
        publish: async (options) => {
          calls++;
          await options.authorize();
          if (calls === 1) throw Error("sensitive failure");
          return { url: "https://github.com/org/product/pull/12", tree: head };
        },
      },
    );
  await run("observe");
  assert.equal(writes.length, 0);
  await run();
  now += 1800001;
  await run();
  await run();
  assert.equal(calls, 2);
  assert.equal(writes.length, 4);
  assert.match(writes[0] ?? "", /started/i);
  assert.match(writes[1] ?? "", /blocked/i);
  assert.match(writes[2] ?? "", /Retrying.*2 of 3/i);
  assert.match(writes[3] ?? "", /Draft ready for review[\s\S]*maintainer.*required CI/i);
  assert.match(writes[3] ?? "", /pull[/]12/);
  assert.doesNotMatch(writes.join(""), /Incorrect result|sensitive failure/);
  db.close();
});

import { updateStatus } from "../src/sources/status.ts";

test("Linear uses the returned comment receipt, skips identical checks and retries failed edits", async () => {
  const db = new DatabaseSync(":memory:");
  const calls: string[] = [];
  let fail = false;
  const linear = tracker(
    "queue",
    { ...config, kind: "linear", statusComment: true, writeEnv: "WRITE" },
    { ...env, WRITE: "writer" },
    async (_, init) => {
      const { query, variables } = JSON.parse(String(init?.body));
      const method = query.includes("commentCreate") ? "commentCreate" : "commentUpdate";
      calls.push(method);
      assert.equal(new Headers(init?.headers).get("authorization"), "writer");
      if (method === "commentCreate") assert.equal(variables.issue, "abc");
      else assert.equal(variables.comment, "xyz");
      if (fail) return Response.json({ errors: [{}] });
      return Response.json({
        data: { [method]: { success: true, comment: { id: "xyz", issue: { id: "abc" } } } },
      });
    },
  );
  const post = (body: string) =>
    updateStatus(
      db,
      "key",
      body,
      0,
      async () => {},
      (comment) => linear.status("abc", body, comment),
    );
  await post("Started");
  await post("Waiting");
  await post("Waiting");
  fail = true;
  await assert.rejects(post("Passed"));
  fail = false;
  await post("Passed");
  await post("Passed");
  assert.deepEqual(calls, ["commentCreate", "commentUpdate", "commentUpdate", "commentUpdate"]);
  db.close();
});

test("an unconfirmed edit cannot leave the previous handoff cached as current", async (t) => {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  let visible = "";
  const post = (body: string, lost = false) =>
    updateStatus(
      db,
      "ticket",
      body,
      123,
      async () => {},
      async (comment) => {
        assert.equal(comment, visible ? "receipt" : undefined);
        visible = body;
        if (lost) throw Error("lost acknowledgement");
        return "receipt";
      },
    );
  await post("Ready for QA");
  await assert.rejects(post("Checks failed", true));
  assert.equal(visible, "Checks failed");
  await post("Ready for QA");
  assert.equal(visible, "Ready for QA");
});

test("a missing comment receipt cannot produce a duplicate after restart", async () => {
  const db = new DatabaseSync(":memory:");
  let writes = 0;
  const send = async () => {
    writes++;
    throw Error("lost acknowledgement");
  };
  await assert.rejects(
    updateStatus(
      db,
      "k",
      "started",
      0,
      async () => {
        throw Error("revoked");
      },
      send,
    ),
  );
  assert.equal(writes, 0);
  await assert.rejects(updateStatus(db, "k", "started", 1, async () => {}, send));
  await assert.rejects(updateStatus(db, "k", "ready", 90000, async () => {}, send));
  assert.equal(writes, 1);
  db.close();
});

test("source drafts use the operator's named Codex login without an API key and reject invalid settings", async () => {
  const inputs = {
    ...env,
    HEXYBOT_MODEL_KEY: undefined,
    HEXYBOT_SOURCE_CODEX_ACCOUNT: "work",
    HEXYBOT_CODEX_SECRET: "s".repeat(40),
    HEXYBOT_CODEX_REASONING_EFFORT: "medium",
  };
  for (const [vars, expected] of [
    [inputs, "published"],
    [{ ...inputs, HEXYBOT_SOURCE_CODEX_ACCOUNT: undefined, HEXYBOT_MODEL_KEY: "fake" }, "blocked"],
    [{ ...inputs, HEXYBOT_CODEX_REASONING_EFFORT: "unknown" }, "blocked"],
    [{ ...inputs, HEXYBOT_CODEX_SECRET: undefined }, "blocked"],
  ] as const) {
    const db = new DatabaseSync(":memory:");
    let calls = 0;
    const result = await reconcile({ ...settings, provider: "codex", model: "gpt-6.3-astra" }, db, {
      request: fake(item),
      env: vars,
      current: () => true,
      publish: async () => {
        calls++;
        return { url: "https://github.com/org/product/pull/1", tree: head };
      },
    });
    db.close();
    assert.equal(result[0]?.action, expected);
    assert.equal(calls, expected === "published" ? 1 : 0);
  }
});

for (const outcome of [
  "sent",
  "timeout",
  "person",
  "mismatch",
  "invalid-handle",
  "disabled",
  "early-failure",
  "uncertain-write",
  "passive-github",
  "passive-offline-github",
  "late-github",
  "qa-github",
  "promote",
  "complete",
  "github",
  "fast-github",
  "lost-handoff-github",
  "offline-github",
  "plan-github",
  "plan-command-github",
  "plan-command-marker-github",
  "plan-command-timeout-github",
  "plan-passive-github",
  "plan-lost-handoff-github",
])
  test(`only a current tracker receipt can advance a published draft after review (${outcome})`, async (t) => {
    const db = new DatabaseSync(":memory:");
    t.after(() => db.close());
    const row = { ...item };
    const url = "https://github.com/org/product/pull/8",
      next = "c".repeat(40);
    let branch = "",
      sha = head,
      writes = 0;
    let planNote = "";
    const plan = outcome.startsWith("plan-");
    const command = outcome.startsWith("plan-command-");
    const timeout = outcome.includes("timeout");
    const native = outcome.endsWith("github");
    const offline = outcome.endsWith("offline-github");
    const passive = outcome.includes("passive-") || outcome === "late-github";
    const mention =
      outcome === "person"
        ? 12
        : ["sent", "timeout", "mismatch", "invalid-handle"].includes(outcome)
          ? 8
          : undefined;
    let changes = false;
    let criterionChecks = 0;
    let localChecks = 0,
      hasRun = false,
      jobSkipped = false;
    const complete = outcome === "complete" || native;
    let gatePassed = true,
      dispatches = 0;
    const promotion = outcome === "promote" || complete;
    let merged = false,
      doneState = "done",
      done = 0,
      merges = 0;
    let qaAccepted = false;
    const squash = "d".repeat(40);
    let proof = "",
      ready = false,
      artifact = false;
    let reviewed = false,
      requests = 0;
    const request = fake(row, true, (path, init) => {
      if (plan && path.startsWith("https://plan.test/")) {
        if (path.includes("/projects/APP/issues?")) return done ? [] : [{ id: 5 }];
        if (path.endsWith("/projects/APP"))
          return { project: { id: 2 }, columns: [{ id: 9, stateType: "completed" }] };
        if (path.includes("/issues/5/feed?"))
          return {
            items: [
              {
                id: 7,
                kind: "activity",
                issueId: 5,
                action: "label_add",
                actorUserId: "owner",
                payload: { to: { id: 3 } },
              },
            ],
            nextCursor: null,
          };
        if (path.endsWith("/comments") || path.endsWith("/comments/11")) {
          planNote = JSON.parse(String(init?.body)).body;
          return { kind: "comment", id: 11, issueId: 5 };
        }
        assert(path.endsWith("/issues/5"));
        if (init?.method === "PATCH") {
          assert.ok(merged && gatePassed);
          assert.deepEqual(JSON.parse(String(init.body)), { columnId: 9 });
          done++;
          if (outcome === "plan-lost-handoff-github") throw Error("lost Plan response");
        }
        return {
          ...row,
          id: 5,
          description: row.updatedAt,
          projectId: 2,
          columnId: done ? (doneState === "done" ? 9 : 10) : 6,
          assigneeUserId: null,
          delegateUserId: null,
          archivedAt: null,
          shareToken: null,
          labelIds: [3],
        };
      }
      if (complete && path === "https://api.linear.app/graphql") {
        const pageInfo = { hasNextPage: false };
        const ticket = {
          ...row,
          description: row.updatedAt,
          archivedAt: null,
          trashed: false,
          team: { id: "t", visibility: "private" },
          project: { id: "product" },
          state: { id: "ready", type: "backlog" },
          labels: { nodes: row.labels.map((id) => ({ id })), pageInfo },
        };
        const note = { success: true, comment: { id: "note", issue: { id: row.id } } };
        if (String(init?.body).includes("issueUpdate")) {
          assert.ok(merged);
          done++;
          if (outcome === "lost-handoff-github") throw Error("lost Linear response");
        }
        return {
          data: {
            organization: { id: "workspace" },
            issues: { nodes: done ? [] : [ticket], pageInfo },
            issue: {
              ...ticket,
              state: done ? { id: doneState, type: "completed" } : ticket.state,
              history: {
                nodes: [
                  { actorId: "owner", createdAt: "2026-01-01T00:00:00Z", addedLabelIds: ["bot"] },
                ],
                pageInfo,
              },
            },
            workflowState: { id: "done", team: { id: "t" }, type: "completed" },
            issueUpdate: { success: true, issue: { id: row.id, state: { id: "done" } } },
            commentCreate: note,
            commentUpdate: note,
          },
        };
      }
      if (promotion) {
        if (path.includes("/compare/"))
          return { status: "ahead", merge_base_commit: { sha: squash } };
        if (path.endsWith("/git/commits/" + squash))
          return { sha: squash, tree: { sha }, parents: [{ sha: head }] };
        const gate = {
          id: 21,
          workflow_id: 11,
          repository: { id: 1 },
          event: "pull_request",
          head_sha: sha,
          status: "completed",
          conclusion: offline && !ready ? "skipped" : gatePassed ? "success" : "failure",
          run_attempt: 1,
          run_number: 1,
          pull_requests: [{ number: 8, base: { sha: head } }],
        };
        if ((ready || hasRun) && path.includes("/runs?")) return { workflow_runs: [gate] };
        if (path.endsWith("/runs/21")) return gate;
        if (path.includes("/runs/21/jobs?"))
          return {
            jobs: [
              {
                name: "CI",
                run_id: 21,
                head_sha: sha,
                run_attempt: 1,
                conclusion: offline && !ready ? (jobSkipped ? "skipped" : "failure") : "success",
              },
            ],
          };
        if (String(init?.body).includes("mergePullRequest")) {
          merges++;
          merged = true;
          throw Error("lost response");
        }
        if (path.includes("/files?")) return [{ filename: "lib.ts" }];
        if (path.includes("/runs?")) return { workflow_runs: [] };
        if (path.endsWith("/dispatches")) {
          assert.deepEqual(JSON.parse(String(init?.body)).inputs, {
            candidate_sha: sha,
            ...(plan ? { show_fixture: "true" } : {}),
          });
          dispatches++;
          return { workflow_run_id: 20 };
        }
        if (path.endsWith("/runs/20"))
          return {
            id: 20,
            workflow_id: 12,
            repository: { id: 1 },
            event: "workflow_dispatch",
            head_sha: head,
            status: "completed",
            conclusion: "success",
            run_attempt: 1,
          };
        if (path.includes("/jobs?"))
          return {
            jobs: [
              {
                name: "device",
                run_id: 20,
                head_sha: head,
                run_attempt: 1,
                conclusion: "success",
                steps: [{ name: `HexyBot verified ${sha} attempt 1`, conclusion: "success" }],
              },
            ],
          };
        if (path.includes("/artifacts?"))
          return {
            total_count: artifact ? 1 : 0,
            artifacts: artifact
              ? [
                  {
                    name: `hexybot-evidence-${sha}-1`,
                    id: 51,
                    expired: false,
                    workflow_run: { id: 20, head_sha: head, repository_id: 1 },
                  },
                ]
              : [],
          };
        if (
          path.endsWith("/issues/8/comments") &&
          init?.method === "POST" &&
          String(JSON.parse(String(init.body)).body).startsWith("HexyBot ")
        ) {
          proof = JSON.parse(String(init.body)).body;
          return Response.json({ id: 50 }, { status: 201 });
        }
        if (path.endsWith("/graphql")) {
          if (String(init?.body).includes("convertPullRequestToDraft")) {
            assert(ready && changes);
            ready = false;
            return {
              data: {
                convertPullRequestToDraft: {
                  pullRequest: { id: "P", headRefOid: sha, isDraft: true },
                },
              },
            };
          }
          if (String(init?.body).includes("mutation")) {
            assert.ok(proof);
            ready = true;
            return {
              data: {
                markPullRequestReadyForReview: {
                  pullRequest: { id: "P", headRefOid: sha, isDraft: false },
                },
              },
            };
          }
          return {
            data: {
              repository: {
                databaseId: 1,
                isPrivate: true,
                pullRequest: {
                  state: "OPEN",
                  isDraft: !ready,
                  author: { databaseId: 7 },
                  autoMergeRequest: native ? { enabledAt: "yesterday" } : null,
                  isInMergeQueue: false,
                  mergeStateStatus: "CLEAN",
                  id: "P",
                  headRefOid: sha,
                  baseRefOid: head,
                  baseRefName: "main",
                  headRefName: branch,
                  headRepository: { databaseId: 1 },
                  reviewDecision: passive ? "REVIEW_REQUIRED" : null,
                  reviewThreads: { pageInfo: { hasNextPage: false }, nodes: [] },
                },
              },
            },
          };
        }
      }
      if (path.endsWith("/issues/8/comments") && init?.method === "POST") {
        requests++;
        assert.deepEqual(JSON.parse(String(init.body)), {
          body:
            outcome === "plan-command-marker-github"
              ? `/review\n\n<!-- hexybot-plan:5:${sha} -->`
              : command
                ? "/review"
                : outcome === "person"
                  ? "@peer Please review this draft."
                  : "@review-bot[bot] Please review this draft.",
        });
        if (timeout) throw Error("lost response");
        return Response.json({ id: 33 }, { status: 201 });
      }
      if (path.endsWith("/user/8"))
        return {
          id: outcome === "mismatch" ? 99 : 8,
          type: "Bot",
          login: outcome === "invalid-handle" ? "other @review-bot[bot]" : "review-bot[bot]",
        };
      if (path.endsWith("/user/12")) return { id: 12, type: "User", login: "peer" };
      if (path.includes("/branches?")) return branch ? [{ name: branch, commit: { sha } }] : [];
      if (path.endsWith("/pulls/8"))
        return {
          number: 8,
          state: merged ? "closed" : "open",
          merged,
          merge_commit_sha: merged ? squash : null,
          draft: !ready,
          mergeable: true,
          commits: 1,
          changed_files: 1,
          user: { type: "Bot", id: 7 },
          head: { repo: { id: 1 }, ref: branch, sha },
          base: { repo: { id: 1 }, ref: "main", sha: head },
        };
      if (path.includes("/git/commits/")) return { tree: { sha } };
      if (path.includes("/check-runs?"))
        return {
          total_count: 1,
          check_runs: [
            {
              app: { id: 10 },
              name: "CI",
              head_sha: sha,
              status: "completed",
              conclusion: reviewed && (!promotion || ready) ? "success" : "skipped",
            },
          ],
        };
      if (passive && path.includes("/reviews?"))
        return changes
          ? [
              {
                state: "CHANGES_REQUESTED",
                commit_id: sha,
                user: { type: "Bot", id: 9 },
                body: "Handle empty input.",
              },
            ]
          : reviewed
            ? [
                {
                  state: "COMMENTED",
                  commit_id: sha,
                  user: { type: "Bot", id: 8 },
                  body: "Summary",
                },
              ]
            : [];
      if (!reviewed && path.includes("/reviews?")) return [];
      if (path.includes("/reviews?"))
        return [
          {
            state: promotion ? "APPROVED" : "CHANGES_REQUESTED",
            commit_id: sha,
            user: { id: 8, type: "Bot" },
            body: "Handle empty input.",
          },
        ];
      if (path.includes("/comments?")) return [];
    });
    const run = (dailyLimit: Policy["dailyLimit"] = 2) =>
      reconcile(
        {
          ...settings,
          ...(complete
            ? {
                trackers: {
                  qa: {
                    ...config,
                    kind: "linear" as const,
                    scope: "t",
                    cancelAuthor: 7,
                    statusComment: true,
                    writeEnv: "WRITE",
                    labelActors: ["owner"],
                    doneState: "done",
                    ...(plan
                      ? {
                          kind: "itsaplan" as const,
                          tenant: "APP",
                          endpoint: "https://plan.test",
                          project: "2",
                          state: "6",
                          label: "3",
                          ignore: "4",
                          doneState: "9",
                        }
                      : {}),
                    ...(offline ? { offlineDraftCheck: true as const } : {}),
                    ...(outcome === "qa-github" ? { chatQA: true as const } : {}),
                    ...(passive ? { reviewOnReady: true as const } : {}),
                    mergeController: native ? ("github" as const) : ("worker" as const),
                  },
                },
              }
            : {}),
          installation: "9",
          ...(outcome === "plan-command-marker-github" ? { planReviewMarker: true as const } : {}),
          ...(command ? { planReviewCommand: "qa" } : {}),
          requestReview: outcome === "disabled" || passive ? [] : ["qa"],
          ...(promotion
            ? {
                promoteDrafts: ["qa"],
                verification: offline
                  ? [
                      {
                        workflow: 11,
                        evidence: true,
                        paths: ["**"],
                        jobs: ["CI"],
                        deferSkippedDraftRun: true,
                      },
                    ]
                  : [
                      { workflow: 11, evidence: true, paths: ["**"], jobs: ["CI"] },
                      {
                        workflow: 12,
                        paths: ["**"],
                        jobs: ["device"],
                        dispatch: { inputs: {} },
                        evidence: true,
                        ...(plan
                          ? { capturePaths: ["lib.ts"], captureInput: "show_fixture" }
                          : { capture: true }),
                      },
                    ],
              }
            : {}),
          dailyLimit,
          coordination: { mode: "enforce", graceMinutes: 0 },
          drafts: {
            qa: {
              ...scope,
              ...(outcome === "passive-offline-github" || outcome === "late-github"
                ? { criteria: [{ id: "behavior", check: ["behavior"] }] }
                : {}),
              ...(outcome === "late-github" ? { regression: ["probe"] } : {}),
              buildPaths: ["lib.ts"],
              image: `node@sha256:${"b".repeat(64)}`,
            },
          },
          repairs: {
            qa: {
              author: 7,
              owners: [12],
              reviewers: passive ? [8, 9] : [8],
              ...(mention ? { reviewMention: mention } : {}),
              checks: [{ app: 10, name: "CI" }],
              rounds: 1,
              workflow: 11,
            },
          },
        },
        db,
        {
          env: { ...env, WRITE: "write", HEXYBOT_ACTIONS_WRITE: "dispatcher" },
          request,
          current: () => true,
          acceptance: (ticket) => {
            assert.equal(ticket.build, squash);
            assert.equal(ticket.issue, row.id);
            assert.equal(ticket.team, "t");
            assert.equal(ticket.project, "product");
            assert.equal(ticket.organization, "workspace");
            return qaAccepted;
          },
          probe: async (options, command) => {
            assert(offline && reviewed && !ready);
            assert.equal(options.base, sha);
            assert.equal(options.token, env.HEXYBOT_SOURCE_READ);
            assert.deepEqual(options.buildPaths, ["lib.ts"]);
            if (command[0] === "behavior") {
              assert.equal(outcome, "passive-offline-github");
              await options.authorize();
              return ++criterionChecks > 1;
            }
            assert.deepEqual(command, scope.check);
            await options.authorize();
            localChecks++;
            if (localChecks === (outcome === "passive-offline-github" ? 3 : 2)) hasRun = false;
            return artifact;
          },
          publish: async (o) => {
            if (branch && (outcome === "early-failure" || outcome === "uncertain-write")) {
              await o.progress?.("baseline");
              if (outcome === "uncertain-write") await o.progress?.("publishing", head);
              throw Error("interrupted");
            }
            writes++;
            if (!branch) {
              branch = "hexybot/draft-" + o.taskId;
              o.recordCommit?.(sha);
            } else {
              if (outcome === "late-github") {
                assert.deepEqual(o.criteria, [{ id: "behavior", check: ["behavior"] }]);
                assert.equal(o.regression, undefined);
                assert.deepEqual(o.additionalChecks, [["probe"]]);
              }
              assert.ok(o.parent?.update);
              assert.equal(o.base, head);
              await o.authorize();
              row.labels = [];
              await assert.rejects(o.authorize);
              row.labels = ["bot"];
              await o.authorize();
              sha = next;
            }
            await o.outcome?.({
              result: "published",
              candidatesChecked: 1,
              phases: {},
              publication: { url, tree: sha, head: sha },
            });
            return { url, tree: sha };
          },
        },
      );
    assert.equal((await run())[0]?.action, "published");
    row.updatedAt = "changed";
    assert.equal((await run())[0]?.action, "repair-blocked");
    assert.equal(writes, 1);
    assert.equal(requests, 0);
    row.updatedAt = "v1";
    const initial = await run();
    const repeat = await run();
    if (outcome === "disabled") {
      assert.equal(requests, 0);
      return;
    }
    if (outcome === "mismatch" || outcome === "invalid-handle") {
      assert.equal(initial[0]?.action, "repair-blocked");
      assert.equal(requests, 0);
      return;
    }
    assert.equal(requests, mention || command ? 1 : 0);
    if (mention || command)
      assert.equal(initial[0]?.action, !timeout ? "review-requested" : "review-uncertain");
    if (timeout) assert.equal(repeat[0]?.action, "review-uncertain");
    if (passive) assert.equal(initial[0]?.action, "promotion-waiting");
    else assert.equal(ready, false);
    reviewed = true;
    if (promotion) {
      assert.equal((await run())[0]?.action, "promotion-waiting");
      if (plan) {
        assert.match(planNote, /Visual evidence missing/);
        assert.match(planNote, /runs\/20\/attempts\/1/);
      }
      assert.ok(!proof && !ready);
      if (offline) {
        hasRun = true;
        assert.equal((await run())[0]?.action, "promotion-waiting");
        assert.equal(localChecks, 0);
        jobSkipped = true;
        assert.equal((await run())[0]?.action, "promotion-waiting");
        assert.equal(localChecks, 1);
        assert.ok(!proof && !ready);
      }
      artifact = true;
      if (offline) {
        if (outcome === "passive-offline-github") {
          assert.equal((await run())[0]?.action, "promotion-waiting");
          assert.equal(criterionChecks, 1);
          assert.equal(ready, false);
          hasRun = true;
        }
        // The matching run disappears during the successful sandbox check.
        assert.equal((await run())[0]?.action, "repair-blocked");
        assert.equal(ready, false);
        assert.equal(db.prepare("SELECT count(*) AS count FROM merge_intents").get()?.count, 0);
        hasRun = true;
      }
      if (passive) {
        changes = true;
        const earlier = writes;
        assert.equal((await run(1))[0]?.action, "repair-budget");
        assert.equal(writes, earlier);
        assert.equal(ready, false);
        changes = false;
      }
      const promoted = await run();
      assert.equal(promoted[0]?.action, "marked-ready");
      if (plan) {
        assert.deepEqual(
          promoted.map((entry) => entry.action),
          ["marked-ready"],
        );
        assert.match(planNote, /Waiting for checks/);
        assert.match(planNote, /runs\/20\/attempts\/1/);
        assert.doesNotMatch(planNote, /draft is open/);
      }
      assert.ok(ready);
      if (native) {
        if (passive) assert.equal(requests, 0);
        if (outcome === "late-github") {
          changes = true;
          assert.equal((await run())[0]?.action, "redrafted");
          assert.equal(ready, false);
          assert.equal((await run())[0]?.action, "repair-executed");
          assert.equal(writes, 2);
          assert.equal(requests, 0);
          assert.equal(done, 0);
          return;
        }
        if (outcome === "github") {
          await run();
          assert.equal(merges, 0);
          assert.equal(done, 0);
        }
        merged = true;
        gatePassed = false;
        assert.equal((await run())[0]?.action, "completion-blocked");
        assert.equal(done, 0);
        gatePassed = true;
        if (offline) {
          assert.equal(localChecks, outcome === "passive-offline-github" ? 4 : 3);
          assert.equal(dispatches, 0);
          assert.match(String(proof), /offline check/);
          assert.match(String(proof), /skipped/);
          assert.equal((await run())[0]?.action, "completed");
          assert.equal(done, 1);
          assert.equal(merges, 0);
          return;
        }
        db.exec("SAVEPOINT missing_receipt; DELETE FROM suite_runs");
        assert.equal((await run())[0]?.action, "completion-blocked");
        assert.equal(dispatches, 1);
        assert.equal(done, 0);
        db.exec("ROLLBACK TO missing_receipt; RELEASE missing_receipt");
        if (outcome === "qa-github") {
          assert.equal((await run())[0]?.action, "awaiting-qa");
          assert.equal(
            db.prepare("SELECT build FROM qa_requests WHERE issue=?").get(row.id)?.build,
            squash,
          );
          assert.equal(done, 0);
          qaAccepted = true;
        }
        if (outcome.endsWith("lost-handoff-github")) {
          assert.equal((await run())[0]?.action, "completion-blocked");
          assert.equal(done, 1);
          assert.equal(db.prepare("SELECT state FROM source_jobs").get()?.state, "published");
          doneState = "other";
          assert.equal((await run())[0]?.action, "completion-blocked");
          doneState = "done";
          merged = false;
          assert.equal((await run())[0]?.action, "completion-blocked");
          merged = true;
        }
        assert.equal((await run())[0]?.action, "completed");
        assert.equal(db.prepare("SELECT state FROM source_jobs").get()?.state, "completed");
        await run();
        assert.equal(done, 1);
        assert.equal(merges, 0);
      } else if (complete) {
        assert.equal((await run())[0]?.action, "repair-blocked");
        assert.equal(merges, 1);
        assert.equal(done, 0);
        assert.equal((await run())[0]?.action, "completed");
        await run();
        assert.equal(done, 1);
        assert.equal(merges, 1);
      }
      assert.deepEqual(proof.split("\n"), [
        `HexyBot verified draft commit \`${head}\`.`,
        "",
        "Verification runs and available evidence",
        "- https://github.com/org/product/actions/runs/20/attempts/1",
        "- https://github.com/org/product/actions/runs/20/artifacts/51",
      ]);
      return;
    }
    if (outcome === "early-failure" || outcome === "uncertain-write") {
      const early = outcome === "early-failure";
      assert.equal((await run(8))[0]?.action, early ? "repair-retryable" : "repair-uncertain");
      if (early) assert.equal((await run(8))[0]?.action, "repair-held");
      assert.equal((await run(8))[0]?.action, "repair-held");
      assert.equal(db.prepare("SELECT count FROM source_budget").get()?.count, early ? 3 : 2);
      return;
    }
    if (outcome === "sent") {
      db.exec("UPDATE source_budget SET count=100");
      assert.equal((await run(100))[0]?.action, "repair-budget");
      assert.equal((await run("unlimited"))[0]?.action, "repair-executed");
      assert.equal(db.prepare("SELECT count FROM source_budget").get()?.count, 101);
    } else assert.equal((await run())[0]?.action, "repair-executed");
    assert.equal(db.prepare("SELECT tree FROM published_trees").get()?.tree, next);
    assert.equal((await run())[0]?.action, "repair-budget");
    assert.equal(writes, 2);
  });

test("Linear untag closes only the recorded bot head and a merge always wins", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  for (const race of ["open", "lost", "merged", "edited", "retag", "incomplete", "racing-merge"]) {
    const db = new DatabaseSync(":memory:");
    t.after(() => db.close());
    const pageInfo = { hasNextPage: false };
    const row = {
      ...item,
      archivedAt: null,
      trashed: false,
      team: { id: "team", visibility: "private" },
      project: { id: "product" },
      state: { id: "ready", type: "unstarted" },
      labels: { nodes: [{ id: "bot" }], pageInfo },
    };
    let branch = "",
      writes = 0,
      reads = 0,
      lookups = 0,
      closed = race === "merged";
    const url = "https://github.com/org/product/pull/8";
    const request = fake(item, true, (path, init) => {
      if (path.includes("linear.app")) {
        const single = JSON.parse(String(init?.body)).variables.issue;
        if (single && ++reads === 2 && race === "retag") row.labels.nodes = [{ id: "bot" }];
        return {
          data: {
            organization: { id: "workspace" },
            ...(single ? { issue: row } : { issues: { pageInfo, nodes: [row] } }),
          },
        };
      }
      if (path.includes("/pulls?state=all") && race === "lost") {
        assert.equal(new URL(path).searchParams.get("head"), "org:" + branch);
        if (++lookups === 1) return [];
        if (lookups === 2) return [{ number: 8 }, { number: 9 }];
        return [{ number: 8 }];
      }
      if (path.endsWith("/pulls/8")) {
        if (init?.method === "PATCH") {
          assert.deepEqual(JSON.parse(String(init.body)), { state: "closed" });
          writes++;
          closed = true;
          if (race === "racing-merge") return new Response(null, { status: 422 });
        }
        return {
          number: 8,
          state: closed ? "closed" : "open",
          merged: closed && race.includes("merge"),
          user: { id: 7, type: "Bot" },
          head: { ref: branch, repo: { id: 1 }, sha: race === "edited" ? "b".repeat(40) : head },
          base: { repo: { id: 1 }, ref: "main" },
        };
      }
    });
    const run = () =>
      reconcile(
        {
          ...settings,
          installation: "9",
          coordination: { mode: "enforce", graceMinutes: 0 },
          trackers: { qa: { ...config, kind: "linear", scope: "team", cancelAuthor: 7 } },
        },
        db,
        {
          env,
          request,
          current: () => true,
          publish: async (o) => {
            branch = "hexybot/draft-" + o.taskId;
            o.recordCommit?.(head);
            if (race === "lost") {
              o.beforePull?.(head);
              row.labels.nodes = [];
              t.mock.timers.tick(30000);
              await new Promise((resolve) => setImmediate(resolve));
              throw Error("response lost after GitHub accepted");
            }
            await o.outcome?.({
              result: "published",
              candidatesChecked: 1,
              phases: {},
              publication: { url, tree: head, head },
            });
            return { url, tree: head };
          },
        },
      );
    assert.equal((await run())[0]?.action, race === "lost" ? "cancel-blocked" : "published");
    row.labels.nodes = [];
    if (race === "lost") {
      assert.equal((await run())[0]?.action, "cancel-blocked");
      assert.equal((await run())[0]?.action, "cancel-blocked");
      assert.equal(writes, 0);
    }
    if (race === "incomplete") row.labels.pageInfo = { hasNextPage: true };
    const result = await run();
    if (race === "open" || race === "lost") assert.equal(result[0]?.action, "cancelled");
    if (race.includes("merge")) assert.equal(result[0]?.action, "completed");
    await run();
    assert.equal(writes, ["open", "lost", "racing-merge"].includes(race) ? 1 : 0, race);
  }
});

test("untag interrupts an active verifier even between model calls", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  const row = {
    ...item,
    archivedAt: null,
    trashed: false,
    team: { id: "team", visibility: "private" },
    project: { id: "product" },
    state: { id: "ready", type: "unstarted" },
    labels: { nodes: [{ id: "bot" }], pageInfo: { hasNextPage: false } },
  };
  const request = fake(item, true, (path) =>
    path.includes("linear.app")
      ? {
          data: {
            organization: { id: "workspace" },
            issue: row,
            issues: { pageInfo: { hasNextPage: false }, nodes: [row] },
          },
        }
      : undefined,
  );
  let aborted = false;
  const result = await reconcile(
    {
      ...settings,
      installation: "9",
      coordination: { mode: "enforce", graceMinutes: 0 },
      trackers: { qa: { ...config, kind: "linear", scope: "team", cancelAuthor: 7 } },
    },
    db,
    {
      env,
      request,
      current: () => true,
      publish: async (o) => {
        row.labels.nodes = [];
        t.mock.timers.tick(30000);
        await new Promise((resolve) => setImmediate(resolve));
        aborted = o.signal.aborted;
        throw Error("end");
      },
    },
  );
  assert.equal(aborted, true);
  assert.equal(result[0]?.action, "cancelled");
});

test("a private Plan ticket can use its own approved files without widening the project", async () => {
  const policy = {
    ...settings,
    trackers: {
      plan: {
        ...config,
        kind: "itsaplan" as const,
        tenant: "APP",
        project: "42",
        state: "7",
        label: "3",
      },
    },
    drafts: { plan: scope },
    ticketDrafts: {
      plan: {
        "5": {
          ...scope,
          paths: ["view.tsx", "view.test.tsx"],
          largeTargets: true,
          newTests: ["view.test.tsx"],
          criteria: [{ id: "visible", check: ["test-visibility"] }],
        },
      },
    },
  };
  for (const id of [5, 6]) {
    const db = new DatabaseSync(":memory:");
    const row = {
      ...item,
      id,
      projectId: 42,
      sequenceNumber: 13,
      columnId: 7,
      archivedAt: null,
      shareToken: null,
      labelIds: [3],
      assigneeUserId: null,
      delegateUserId: null,
    };
    let received: unknown;
    const result = await reconcile(policy, db, {
      env,
      current: () => true,
      request: fake(item, true, (url) =>
        url.endsWith("/issues/" + id)
          ? row
          : url.includes("/projects/APP/issues?")
            ? [{ id }]
            : undefined,
      ),
      publish: async (options) => {
        received = [options.paths, options.largeTargets];
        assert.deepEqual(options.createPaths, id === 5 ? ["view.test.tsx"] : undefined);
        assert.deepEqual(
          options.criteria,
          id === 5 ? [{ id: "visible", check: ["test-visibility"] }] : undefined,
        );
        return { url: "https://github.com/org/product/pull/1", tree: head };
      },
    });
    db.close();
    assert.equal(result[0]?.action, "published");
    assert.deepEqual(
      received,
      id === 5 ? [["view.tsx", "view.test.tsx"], true] : [["lib.ts"], undefined],
    );
  }
});

test("a linked Plan copy defers to tagged or active Linear work and remembers the owner", async () => {
  for (const state of [
    "tagged",
    "started",
    "lostNotice",
    "unknown",
    "free",
    "prior",
    "activePlan",
    "assignedPlanFirst",
    "assignedLinearFirst",
    "unscoped",
    "stale",
  ]) {
    const assigned = state.startsWith("assigned");
    const db = new DatabaseSync(":memory:");
    const linear = { ...config, kind: "linear" as const, scope: "team", project: "project" };
    const plan = {
      ...config,
      kind: "itsaplan" as const,
      tenant: "APP",
      project: "42",
      state: "7",
      label: "3",
      statusComment: true,
      writeEnv: "READ",
    };
    const policy = {
      ...settings,
      coordination: { mode: "enforce" as const, graceMinutes: 0 },
      trackers: state === "assignedPlanFirst" ? { plan, linear } : { linear, plan },
      drafts: { plan: scope, linear: scope },
      mirrors: [{ plan: "plan", ticket: "5", linear: "linear", issue: "original" }],
    };
    let planReads = 0;
    let active = state === "activePlan" || assigned ? "tagged" : state === "prior" ? "free" : state,
      posts = 0,
      calls = 0;
    const run = () =>
      reconcile(policy, db, {
        env,
        current: () => true,
        publish: async () => {
          calls++;
          return { url: "https://github.com/org/product/pull/1", tree: head };
        },
        request: fake(item, true, (url) => {
          if (url.includes("api.linear.app")) {
            const issue = {
              id: "original",
              team: { id: "team", visibility: "private" },
              state: {
                type: active === "started" || active === "lostNotice" ? "started" : "backlog",
                id: "ready",
              },
              assignee: null,
              delegate: null,
              archivedAt: null,
              trashed: false,
              labels: {
                nodes: active === "tagged" ? [{ id: "bot" }] : [],
                pageInfo: { hasNextPage: active === "unknown" },
              },
              project: { id: "project" },
              title: "Synthetic",
              description: "test",
              updatedAt: "now",
            };
            return {
              data: {
                organization: { id: "workspace" },
                issue,
                issues: {
                  nodes: active === "tagged" ? [issue] : [],
                  pageInfo: { hasNextPage: false },
                },
              },
            };
          }
          if (url.endsWith("/issues/5/comments")) {
            posts++;
            if (state === "lostNotice") throw Error("lost private notice response");
            return { kind: "comment", issueId: 5, id: 9 };
          }
          if (url.endsWith("/comments/9")) return { kind: "comment", issueId: 5, id: 9 };
          if (url.endsWith("/projects/APP"))
            return {
              project: { id: 42 },
              columns: [
                { id: 7, stateType: "unstarted" },
                { id: 8, stateType: "started" },
              ],
            };
          if (url.includes("/projects/APP/issues?"))
            return state === "activePlan" || (active === "stale" && ++planReads > 1)
              ? []
              : [{ id: 5 }];
          if (url.endsWith("/issues/5"))
            return {
              ...item,
              id: 5,
              projectId: 42,
              sequenceNumber: 13,
              columnId: state === "activePlan" ? 8 : 7,
              archivedAt: null,
              shareToken: null,
              labelIds: [3],
              assigneeUserId: assigned ? "human" : null,
              delegateUserId: null,
            };
          return undefined;
        }),
      });
    if (state === "unscoped") Reflect.deleteProperty(policy.drafts, "plan");
    const first = await run();
    if (state === "unscoped" || state === "stale") {
      assert.equal(db.prepare("SELECT count(*) AS n FROM mirror_claims").get()?.n, 0);
      active = "tagged";
      await run();
      assert.equal(calls, 1);
      db.close();
      continue;
    }
    if (state === "activePlan" || assigned) {
      assert.equal(db.prepare("SELECT count(*) AS n FROM mirror_claims").get()?.n, 0);
      assert.equal(first.find((x) => x.source === "linear")?.action, "duplicate");
      assert.equal(calls, 0);
      db.close();
      continue;
    }
    if (state === "prior") db.exec("DELETE FROM mirror_claims");
    assert.equal(
      first.find((x) => x.source === "plan")?.action,
      state === "free" || state === "prior"
        ? "published"
        : state === "unknown"
          ? "ownership-unavailable"
          : "duplicate",
    );
    if (state === "free" || state === "prior") active = "tagged";
    else if (state === "tagged") active = "free";
    const next = await run();
    if (state === "lostNotice") {
      for (const summary of [first, next]) {
        assert.ok(
          summary.some(
            (s) =>
              s.source === "plan" &&
              s.action === "status-unconfirmed" &&
              s.reason === "missing-comment-receipt",
          ),
        );
        assert.doesNotMatch(JSON.stringify(summary), /lost private notice response|qa-held/);
      }
    }
    if (state === "free" || state === "prior")
      assert.equal(next.find((x) => x.source === "linear")?.action, "duplicate");
    assert.equal(calls, state === "tagged" || state === "free" || state === "prior" ? 1 : 0);
    assert.equal(posts, state === "unknown" ? 0 : 1);
    db.close();
  }
});

test("conflicting prior jobs block only their linked pair and never erase receipts", async () => {
  const { mirrorClaims } = await import("../src/sources/mirrors.ts");
  const db = new DatabaseSync(":memory:");
  db.exec(
    "CREATE TABLE source_jobs(key TEXT PRIMARY KEY); INSERT INTO source_jobs VALUES('plan:5'),('linear:first')",
  );
  const trackers = {
    plan: { ...config, kind: "itsaplan" as const },
    linear: { ...config, kind: "linear" as const, scope: "team" },
  };
  const first = { plan: "plan", ticket: "5", linear: "linear", issue: "first" };
  const key = (s: string, i: string) => [s, i].join(":");
  assert.throws(() => mirrorClaims(db, trackers, [{ ...first, linear: "missing" }], key));
  const claim = mirrorClaims(
    db,
    trackers,
    [first, { ...first, ticket: "6", issue: "second" }],
    key,
  );
  const run = (source: string, id: string) =>
    claim(
      source,
      id,
      async () => false,
      () => true,
      "enforce",
    );
  assert.equal(await run("plan", "5"), "conflict");
  assert.equal(await run("linear", "first"), "conflict");
  const reserve = await run("plan", "6");
  assert(typeof reserve === "function");
  assert.equal(reserve(), true);
  assert.equal(await run("linear", "second"), false);
  assert.equal(db.prepare("SELECT count(*) AS n FROM source_jobs").get()?.n, 2);
  db.close();
});

test("missing ownership fields cannot permanently assign a linked pair", async () => {
  const linear = tracker("linear", { ...config, kind: "linear", scope: "team" }, env, async () =>
    Response.json({
      data: {
        organization: { id: "workspace" },
        issue: {
          id: "original",
          project: { id: config.project },
          team: { id: "team", visibility: "private" },
          state: { type: "backlog" },
          archivedAt: null,
          trashed: false,
          delegate: null,
          labels: { nodes: [], pageInfo: { hasNextPage: false } },
        },
      },
    }),
  );
  await assert.rejects(linear.occupied("original"));
  const plan = tracker("plan", { ...config, kind: "itsaplan", project: "42" }, env, async () =>
    Response.json({
      id: 5,
      projectId: 42,
      archivedAt: null,
      assigneeUserId: null,
      delegateUserId: null,
    }),
  );
  await assert.rejects(plan.occupied("5"));
});

test("unmapped tickets keep the default coordination mode", async () => {
  const db = new DatabaseSync(":memory:");
  const policy = {
    ...settings,
    trackers: {
      qa: config,
      plan: {
        ...config,
        kind: "itsaplan" as const,
        endpoint: "https://plan.test",
        tenant: "APP",
        project: "42",
        state: "7",
      },
      linear: { ...config, kind: "linear" as const, scope: "team" },
    },
    mirrors: [{ plan: "plan", ticket: "5", linear: "linear", issue: "original" }],
  };
  const result = await reconcile(policy, db, {
    env,
    current: () => true,
    request: fake(item, true, (url) =>
      url.includes("plan.test")
        ? []
        : url.includes("linear.app")
          ? {
              data: {
                organization: { id: "workspace" },
                issues: { nodes: [], pageInfo: { hasNextPage: false } },
              },
            }
          : undefined,
    ),
    publish: async () => ({ url: "https://github.com/org/product/pull/1", tree: head }),
  });
  assert.equal(result.find((x) => x.source === "qa")?.action, "published");
  db.close();
});

test("Linear occupancy respects the project and exact unprojected issue", async () => {
  const issue = {
    id: "original",
    team: { id: "team", visibility: "private" },
    state: { type: "started" },
    archivedAt: null,
    trashed: false,
    delegate: null,
    assignee: null,
    project: { id: "other" } as { id: string } | null,
    labels: { nodes: [], pageInfo: { hasNextPage: false } },
  };
  const feed = (project: string, single?: string) =>
    tracker(
      "linear",
      { ...config, kind: "linear", scope: "team", project, issue: single },
      env,
      async () => Response.json({ data: { organization: { id: "workspace" }, issue } }),
    );
  await assert.rejects(feed("project").occupied(issue.id));
  assert.equal(await feed("other").occupied(issue.id), true);
  issue.project = null;
  await assert.rejects(feed("unprojected", "another").occupied(issue.id));
  assert.equal(await feed("unprojected", "original").occupied(issue.id), true);
});

test("unlimited intake keeps daily receipts and per-ticket deduplication", async (t) => {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  let writes = 0;
  const run = async (id: string, dailyLimit?: Policy["dailyLimit"]) =>
    (
      await reconcile({ ...settings, dailyLimit }, db, {
        env,
        current: () => true,
        now: () => 1700000000000,
        request: fake({ ...item, id }),
        publish: async () => ({
          url: "https://github.com/org/product/pull/" + ++writes,
          tree: head,
        }),
      })
    )[0]?.action;
  assert.equal(await run("first", 1), "published");
  assert.equal(await run("second", 1), "deferred");
  assert.equal(await run("second", "unlimited"), "published");
  assert.equal(await run("second", "unlimited"), "published");
  assert.equal(writes, 2);
  db.exec("UPDATE source_budget SET count=100");
  assert.equal(await run("third"), "deferred");
  assert.equal(await run("third", 100), "deferred");
  assert.equal(await run("third", "unlimited"), "published");
  assert.equal(db.prepare("SELECT count FROM source_budget").get()?.count, 101);
  for (const invalid of [0, -1, 101, "false", true])
    await assert.rejects(run("fourth", invalid as Policy["dailyLimit"]));
  assert.equal(writes, 3);
});

test("Linear completion rechecks the trigger actor and requires a completed team state", async () => {
  const pageInfo = { hasNextPage: false };
  let actorId = "someone",
    type = "started",
    writes = 0;
  const row = {
    ...item,
    archivedAt: null,
    trashed: false,
    team: { id: "t", visibility: "private" },
    project: { id: "product" },
    state: { id: "ready", type: "backlog" },
    labels: { nodes: [{ id: "bot" }], pageInfo },
  };
  const source = tracker(
    "linear",
    {
      ...config,
      kind: "linear",
      scope: "t",
      cancelAuthor: 7,
      statusComment: true,
      writeEnv: "WRITE",
      labelActors: ["owner"],
      doneState: "done",
      mergeController: "github",
    },
    { ...env, WRITE: "write" },
    async (_, init) => {
      const { query } = JSON.parse(String(init?.body));
      if (query.includes("issueUpdate")) writes++;
      return Response.json({
        data: {
          organization: { id: "workspace" },
          issues: { nodes: [row], pageInfo },
          issue: {
            id: item.id,
            history: {
              nodes: [{ actorId, createdAt: "2026-01-01T00:00:00Z", addedLabelIds: ["bot"] }],
              pageInfo,
            },
          },
          workflowState: { id: "done", team: { id: "t" }, type },
          issueUpdate: { success: true, issue: { id: item.id, state: { id: "done" } } },
        },
      });
    },
  );
  assert.equal((await source.list()).length, 0);
  actorId = "owner";
  assert.equal((await source.list()).length, 1);
  await assert.rejects(source.handoff(item.id, async () => {}));
  type = "completed";
  await assert.rejects(
    source.handoff(item.id, async () => {
      throw Error("revoked");
    }),
  );
  assert.equal(writes, 0);
  await source.handoff(item.id, async () => {});
  assert.equal(writes, 1);
});

test("completion rejects incomplete merge and verification policies before reading the tracker", async (t) => {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  const binding: Tracker = {
    ...config,
    kind: "linear",
    scope: "t",
    writeEnv: "WRITE",
    statusComment: true,
    doneState: "done",
    cancelAuthor: 7,
    labelActors: ["owner"],
    mergeController: "github",
  };
  const rule = {
    author: 7,
    owners: [12],
    reviewers: [8],
    checks: [{ app: 10, name: "CI" }],
    rounds: 1,
    workflow: 11,
  };
  const policy: Policy = {
    ...settings,
    installation: "9",
    coordination: { mode: "enforce" },
    trackers: { qa: binding },
    requestReview: ["qa"],
    promoteDrafts: ["qa"],
    repairs: { qa: rule },
    verification: [{ workflow: 11, evidence: true, paths: ["**"], jobs: ["CI"] }],
  };
  let reads = 0;
  const run = (patch: Partial<Policy>) =>
    reconcile({ ...policy, ...patch }, db, {
      env,
      request: fake(item, true, () => {
        reads++;
        throw Error("too early");
      }),
      current: () => true,
    });
  for (const patch of [
    { planReviewCommand: "qa" },
    { planReviewCommand: "unknown" },
    { planReviewMarker: true },
    { repairs: { qa: { ...rule, workflow: undefined } } },
    { repairs: { qa: { ...rule, workflow: 12 } } },
    { repairs: { qa: { ...rule, reviewers: [7] } } },
    { repairs: { qa: { ...rule, checks: [] } } },
    { trackers: { qa: { ...binding, mergeController: undefined } } },
    { trackers: { qa: { ...binding, offlineDraftCheck: true } } },
    { trackers: { qa: { ...binding, reviewOnReady: true } } },
    {
      trackers: { qa: { ...binding, reviewOnReady: true, mergeController: "worker" } },
      requestReview: [],
    },
    {
      trackers: { qa: { ...binding, reviewOnReady: true } },
      requestReview: [],
      repairs: { qa: { ...rule, reviewMention: 8 } },
    },
    { repairs: { qa: { ...rule, reviewMention: 99 } } },
    {
      trackers: { qa: { ...binding, offlineDraftCheck: true, mergeController: "worker" } },
      verification: [
        { workflow: 11, evidence: true, deferSkippedDraftRun: true, paths: ["**"], jobs: ["CI"] },
      ],
    },
    { verification: [] },
    { requestReview: [] },
    { promoteDrafts: [] },
  ] satisfies Partial<Policy>[])
    await assert.rejects(run(patch));
  assert.equal(reads, 0);
});

test("a fresh Linear recheck only reads the selected ticket history and rejects changes to any route or opt-out", async () => {
  const pageInfo = { hasNextPage: false };
  const row = {
    ...item,
    archivedAt: null,
    trashed: false,
    team: { id: "team", visibility: "private" },
    project: { id: "product" },
    state: { id: "ready", type: "backlog" },
    labels: { nodes: [{ id: "bot" }, { id: "web" }], pageInfo },
  };
  const histories: string[] = [];
  let incomplete = false;
  let removed = "unrelated";
  const source = tracker(
    "linear",
    {
      ...config,
      kind: "linear",
      scope: "team",
      route: "web",
      routes: ["web", "app"],
      labelActors: ["owner"],
    },
    env,
    async (_, init) => {
      const { query, variables } = JSON.parse(String(init?.body));
      if (query.includes("history")) histories.push(variables.issue);
      const nodes = [row, { ...row, id: "qa2" }].filter(
        (r) => !variables.issue || r.id === variables.issue,
      );
      return Response.json({
        data: {
          organization: { id: "workspace" },
          issues: { nodes, pageInfo },
          issue: {
            id: variables.issue,
            history: {
              pageInfo: { hasNextPage: incomplete && variables.issue === "qa2" },
              nodes: [
                { actorId: "owner", createdAt: "2026-01-01T00:00:00Z", addedLabelIds: ["bot"] },
                { actorId: "other", createdAt: "2026-01-02T00:00:00Z", removedLabelIds: [removed] },
              ],
            },
          },
        },
      });
    },
  );
  assert.equal((await source.list()).length, 2);
  incomplete = true;
  const blocked: string[] = [];
  assert.deepEqual(
    (await source.list(undefined, (id) => blocked.push(id))).map((t) => t.id),
    [item.id],
  );
  assert.deepEqual(blocked, ["qa2"]);
  await assert.rejects(source.list("qa2"));
  incomplete = false;
  histories.length = 0;
  assert.equal((await source.list(item.id)).length, 1);
  assert.deepEqual(histories, [item.id]);
  for (removed of ["app", "skip"]) assert.equal((await source.list(item.id)).length, 0);
});

test("Plan rechecks the tag actor, handles untagging and confirms the completed column", async () => {
  const binding: Tracker = {
    ...config,
    kind: "itsaplan",
    tenant: "APP",
    project: "2",
    state: "6",
    label: "3",
    route: "8",
    ignore: "4",
    statusComment: true,
    writeEnv: "WRITE",
    labelActors: ["owner"],
    doneState: "9",
    mergeController: "github",
    cancelAuthor: 7,
  };
  const row = {
    ...item,
    id: 5,
    projectId: 2,
    columnId: 6,
    assigneeUserId: null,
    delegateUserId: null,
    shareToken: null,
    archivedAt: null,
    labelIds: [3, 8],
  };
  const event = (id: number, action: string, target: number) => ({
    id,
    issueId: 5,
    kind: "activity",
    action,
    actorUserId: "owner",
    payload: { to: { id: target } },
  });
  const tag = event(10, "label_add", 3);
  const history = {
    nextCursor: null,
    items: [event(13, "comment_edited", 0), event(12, "status", 6), event(11, "label_add", 8), tag],
  };
  let stateType = "started",
    writes = 0;
  const feed = tracker("plan", binding, { ...env, WRITE: "write" }, async (url, init) => {
    const path = new URL(String(url)).pathname;
    if (path.endsWith("/projects/APP"))
      return Response.json({ project: { id: 2 }, columns: [{ id: 9, stateType }] });
    if (path.endsWith("/projects/APP/issues")) return Response.json([{ id: 5 }]);
    if (path.endsWith("/issues/5/feed")) return Response.json(history);
    assert(path.endsWith("/issues/5"));
    if (init?.method === "PATCH") {
      writes++;
      row.columnId = JSON.parse(String(init.body)).columnId;
    }
    return Response.json(row);
  });
  const [first] = await feed.list();
  assert(first);
  assert.deepEqual(await feed.list("5"), [first]);
  tag.actorUserId = "other";
  assert.deepEqual(await feed.list(), []);
  tag.actorUserId = "owner";
  history.items.unshift(event(14, "description", 0));
  assert.deepEqual(await feed.list(), []);
  history.items.shift();
  row.labelIds = [8];
  assert(await feed.untagged("5"));
  row.labelIds = [3, 8];
  assert.equal(await feed.untagged("5"), false);
  await assert.rejects(feed.handoff("5", async () => {}));
  assert.equal(writes, 0);
  stateType = "completed";
  await assert.rejects(feed.confirmDone("5"));
  await feed.handoff("5", async () => {
    assert.deepEqual(await feed.list("5"), [first]);
  });
  await feed.confirmDone("5");
  assert.equal(writes, 1);
  row.projectId = 99;
  await assert.rejects(feed.confirmDone("5"));
  await assert.rejects(feed.untagged("5"));
});

test("concurrent tracker drafts reserve editable paths without charging waiting tickets", async () => {
  const db = new DatabaseSync(":memory:");
  const run = (
    id: string,
    path: string,
    publish: NonNullable<Parameters<typeof reconcile>[2]["publish"]>,
  ) =>
    reconcile({ ...settings, drafts: { qa: { ...scope, paths: [path] } } }, db, {
      request: fake({ ...item, id }),
      env,
      current: () => true,
      publish,
    });
  const done = async () => ({ url: "https://github.com/org/product/pull/2", tree: head });
  let blocked: string | undefined;
  const first = await run("qa1", "lib.ts", async () => {
    blocked = (await run("qa2", "lib.ts", done))[0]?.action;
    assert.equal((await run("qa3", "other.ts", done))[0]?.action, "published");
    return done();
  });
  assert.equal(first[0]?.action, "published");
  assert.equal(blocked, "waiting-paths");
  assert.equal(db.prepare("SELECT count FROM source_budget").get()?.count, 2);
  assert.equal((await run("qa2", "lib.ts", done))[0]?.action, "published");
  db.close();
});

test("unrelated open HexyBot drafts defer overlapping work until the change leaves the queue", async () => {
  const { db, data, competing, run } = collision();
  competing.head.ref = "hexybot/draft-" + "f".repeat(32);
  assert.equal((await run())?.reason, "draft-overlap");
  assert.equal(data.writes, 0);
  assert.equal(db.prepare("SELECT * FROM source_budget").all().length, 0);
  data.files = ["other.ts"];
  assert.equal((await run())?.action, "published");
  db.close();
});

test("tracker creation requires private scope, approved test names and independent checks", async () => {
  const criteria = [{ id: "behavior", check: ["trusted"] }];
  for (const fields of [
    { newTests: ["lib.test.ts"] },
    { criteria: [] },
    { criteria, newTests: ["lib.ts"] },
    { criteria, newTests: ["outside.spec.ts"] },
    { criteria: [...criteria, ...criteria] },
  ]) {
    const db = new DatabaseSync(":memory:");
    try {
      const result = await reconcile(
        { ...settings, drafts: { qa: { ...scope, paths: ["lib.ts", "lib.test.ts"], ...fields } } },
        db,
        {
          env,
          current: () => true,
          request: fake(item),
          publish: async () => assert.fail("unexpected draft"),
        },
      );
      assert.equal(result[0]?.action, "invalid-acceptance-policy");
    } finally {
      db.close();
    }
  }
});
