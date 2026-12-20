import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { contextFor, diagnosticEvidence } from "../src/automation/context.ts";
import { prerequisite, track } from "../src/automation/linked.ts";
import { policy } from "../src/automation/policy.ts";
import { Queue } from "../src/automation/queue.ts";
import { work } from "../src/automation/service.ts";

const config = {
  repo: "org/web",
  repoId: 2,
  installation: 7,
  enabled: true,
  mode: "triage",
  owners: [1],
  maxCalls: 1,
};
const checks = [{ app: 7, name: "CI" }];
const api = { id: "api", repo: "org/api", repoId: 1, pr: 11, branch: "main", needs: [], checks };
const types = { ...api, id: "types", repo: "org/web", repoId: 2, pr: 12, needs: ["api"] };
const ui = { ...types, id: "ui", pr: 13, needs: ["types"] };
const linked = { issue: 5, steps: [ui, types, api], gates: ["api"] };
const env = {
  HEXYBOT_READ_1: "one",
  HEXYBOT_READ_2: "two",
  HEXYBOT_NOTIFY_CHAT: "https://hooks.slack.com/test",
  HEXYBOT_NOTIFY_CI: "https://ci.example.test/task",
  HEXYBOT_SIGN_CI: "a".repeat(32),
};
const notifications = [
  { id: "CHAT", type: "slack", events: ["blocked"] },
  { id: "CI", type: "webhook", events: ["blocked", "merged"] },
];
function setup(extra: object) {
  const dir = mkdtempSync(join(tmpdir(), "linked-"));
  const q = new Queue(join(dir, "tasks"), policy({ ...config, ...extra }), "x".repeat(40));
  return {
    q,
    [Symbol.dispose]() {
      q.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}
const sha = "a".repeat(40);
test("follow an API and stacked React PRs, ignore stale CI, notify once per transition and route", async () => {
  using fixture = setup({ linked, notifications });
  const { q } = fixture;
  let merged = 11,
    branch = "types",
    stale = true;
  const request: typeof fetch = async (url, init) => {
    const path = new URL(String(url)).pathname;
    const repoId = path.includes("/api/") ? 1 : 2;
    assert.equal(
      new Headers(init?.headers).get("authorization"),
      repoId === 1 ? "Bearer one" : "Bearer two",
    );
    assert.equal(init?.method, "GET");
    if (path.endsWith("check-runs"))
      return Response.json({
        total_count: 1,
        check_runs: [
          {
            head_sha: stale ? "b".repeat(40) : sha,
            name: "CI",
            app: { id: 7 },
            status: "completed",
            conclusion: "success",
          },
        ],
      });
    if (/reviews|comments/.test(path)) return Response.json([]);
    const number = Number(path.split("/").pop());
    return Response.json({
      number,
      state: number <= merged ? "closed" : "open",
      merged: number <= merged,
      draft: false,
      mergeable: true,
      user: { id: 3 },
      head: { repo: { id: repoId }, ref: "topic", sha },
      base: { repo: { id: repoId }, ref: number === 13 ? branch : "main", sha },
    });
  };
  const first = await track(q, env, request);
  assert.equal(first.steps.find((s) => s.id === "types")?.action, "wait-ci");
  assert.deepEqual(first.steps.find((s) => s.id === "ui")?.blockedBy, ["types"]);
  await track(q, env, request);
  assert.equal(q.deliveries().length, 2);
  const sent: string[] = [];
  const deps = {
    appId: 1,
    env,
    token: async () => assert.fail(),
    engine: async () => assert.fail(),
    request: async (url: RequestInfo | URL, init?: RequestInit) => {
      sent.push(String(url));
      if (String(url).includes("ci.example")) {
        const h = new Headers(init?.headers);
        assert.equal(
          h.get("X-HexyBot-Signature"),
          "sha256=" +
            createHmac("sha256", env.HEXYBOT_SIGN_CI)
              .update(`${h.get("X-HexyBot-Timestamp")}.${init?.body}`)
              .digest("hex"),
        );
        return new Response(null, { status: 403 });
      }
      return new Response("ok");
    },
  };
  await work(q, deps);
  await work(q, deps);
  assert.equal(sent.length, 2);
  assert.deepEqual(
    q
      .deliveries()
      .map((d) => d.status)
      .sort(),
    ["done", "failed"],
  );
  merged = 12;
  stale = false;
  assert.equal((await track(q, env, request)).steps.find((s) => s.id === "ui")?.action, "retarget");
  branch = "main";
  assert.equal((await track(q, env, request)).status, "pending");
  merged = 13;
  assert.equal((await track(q, env, request)).status, "merged");
  assert.equal(q.deliveries().length, 3);
});
test("reject cycles, unknown dependencies and conflicting routes", () => {
  for (const needs of [["ui"], ["missing"]])
    assert.throws(() =>
      policy({ ...config, linked: { ...linked, steps: [ui, types, { ...api, needs }] } }),
    );
  assert.throws(() => policy({ ...config, notifications, notify: "slack" }));
});
test("MCP reads use scoped profiles, never ticket arguments", async () => {
  const profiles = [
    {
      service: "figma",
      file: "ABC",
      tool: "design",
      endpoint: "https://design.example.test/mcp",
      required: true,
    },
    {
      service: "cloudflare",
      prefix: "workers/",
      tool: "health",
      endpoint: "https://cloud.example.test/mcp",
      required: false,
    },
    {
      service: "trigger",
      prefix: "trigger/",
      tool: "recent_failures",
      endpoint: "https://tasks.example.test/mcp",
      required: true,
    },
  ];
  const p = policy({
    ...config,
    paths: ["workers/api.ts", "trigger/task.ts"],
    diagnostics: profiles,
  });
  const workersOnly = policy({ ...config, paths: ["workers/api.ts"], diagnostics: profiles });
  const tools: string[] = [];
  const tokens = {
    HEXYBOT_MCP_FIGMA: "a".repeat(32),
    HEXYBOT_MCP_CLOUDFLARE: "b".repeat(32),
    HEXYBOT_MCP_TRIGGER: "c".repeat(32),
  };
  const request: typeof fetch = async (url, init) => {
    if (String(url) === "https://tasks.example.test/mcp")
      assert.equal(
        new Headers(init?.headers).get("authorization"),
        `Bearer ${tokens.HEXYBOT_MCP_TRIGGER}`,
      );
    const m = JSON.parse(String(init?.body));
    if (m.id === 1)
      return Response.json({
        jsonrpc: "2.0",
        id: 1,
        result: { protocolVersion: "2025-11-25", capabilities: { tools: {} } },
      });
    if (!m.id) return new Response(null, { status: 202 });
    tools.push(m.params.name);
    assert.deepEqual(m.params.arguments, {});
    return Response.json({ jsonrpc: "2.0", id: 2, result: { content: [] } });
  };
  await contextFor(p, "https://www.figma.com/design/ABC/page", tokens, request);
  assert.deepEqual(tools, ["design", "health", "recent_failures"]);
  const large = profiles.map(({ service }) => ({ service, data: "x".repeat(1500) }));
  const suffix = diagnosticEvidence(p, large, 3700);
  assert.ok(suffix.length <= 3700);
  assert.match(suffix, /"cloudflare","omitted":true/);
  assert.match(suffix, /"trigger","data":/);
  assert.throws(() => diagnosticEvidence(p, large, 2700), /required diagnostics/i);
  tools.length = 0;
  await contextFor(workersOnly, "Trigger.dev run from another project", tokens, request);
  assert.deepEqual(tools, ["health"]);
  await assert.rejects(
    contextFor(p, "Task timed out", { ...tokens, HEXYBOT_MCP_TRIGGER: "" }, request),
  );
  await assert.rejects(contextFor(p, "Figma https://figma.com/design/other/x", tokens, request));
});
test("approved prerequisite survives a replay without a duplicate issue", async () => {
  using fixture = setup({
    linked: {
      issue: 5,
      gates: ["backend"],
      steps: [
        {
          id: "backend",
          repo: "org/api",
          repoId: 1,
          needs: [],
          create: { title: "Add estimates", body: "Expose an optional estimate." },
        },
      ],
    },
  });
  let writes = 0,
    field = "Acceptance criteria";
  const request: typeof fetch = async (url, init) => {
    if (init?.method === "POST") {
      writes++;
      assert.deepEqual(JSON.parse(String(init.body)), {
        title: "[Feature] Add estimates",
        body: "### Summary\n\nExpose an optional estimate.\n\n### Acceptance criteria\n\n_No response_",
      });
      return Response.json({ number: 17 }, { status: 201 });
    }
    if (String(url).endsWith("issues/5"))
      return Response.json({ number: 5, state: "open", updated_at: "v1" });
    if (String(url).endsWith("/api/git/trees/main?recursive=1"))
      return Response.json({
        sha,
        truncated: false,
        tree: [
          {
            type: "blob",
            mode: "100644",
            size: 200,
            sha,
            path: ".github/ISSUE_TEMPLATE/feature.yml",
          },
        ],
      });
    if (String(url).endsWith(`/api/git/blobs/${sha}`))
      return Response.json({
        sha,
        encoding: "base64",
        content: Buffer.from(`title: "[Feature] "
body:
  - type: textarea
    attributes:
      label: Summary
  - type: textarea
    attributes:
      label: ${field}
`).toString("base64"),
      });
    return Response.json(
      String(url).endsWith("/api")
        ? { id: 1, full_name: "org/api", default_branch: "main" }
        : { id: 2, full_name: "org/web" },
    );
  };
  const tokens = { ...env, HEXYBOT_ISSUES_1: "write" };
  const preview = await prerequisite(fixture.q, "backend", undefined, tokens, request);
  assert.equal(writes, 0);
  assert.ok(preview.approval);
  assert.match(JSON.stringify(preview.preview), /\[Feature\] Add estimates/);
  field = "Environment";
  await assert.rejects(prerequisite(fixture.q, "backend", preview.approval, tokens, request));
  assert.equal(writes, 0);
  field = "Acceptance criteria";
  await assert.rejects(prerequisite(fixture.q, "backend", "wrong", tokens, request));
  for (let i = 0; i < 2; i++)
    assert.equal(
      (await prerequisite(fixture.q, "backend", preview.approval, tokens, request)).number,
      17,
    );
  assert.equal(writes, 1);
  assert.equal(fixture.q.budget().writes, 1);
  assert.equal(fixture.q.snapshot(5).generation, 1);
});

test("a gate delays the draft without spending an attempt and rechecks the issue on resume", async () => {
  using fixture = setup({
    mode: "automatic",
    autoLabel: "small",
    paths: ["src/example.ts"],
    check: ["node", "--test"],
    image: `node@sha256:${sha}${"a".repeat(24)}`,
    linked: {
      issue: 5,
      steps: [{ id: "api", repo: "org/api", repoId: 1, issue: 11, needs: [] }],
      gates: ["api"],
    },
  });
  const { q } = fixture;
  const user = { id: 1, login: "owner", type: "User" };
  const issue = {
    number: 5,
    id: 22,
    assignees: [],
    user,
    title: "Add estimate",
    body: "Display estimated time",
    state: "open",
    labels: [{ name: "small" }],
  };
  const { digest } = await import("../src/core.ts");
  const job = q.enqueue(
    "draft",
    { number: 5, actor: { id: 1 }, version: digest([22, issue.title, issue.body, 1]), base: sha },
    "draft",
  );
  let completed = false,
    published = 0;
  const request: typeof fetch = async (url) => {
    const path = new URL(String(url)).pathname;
    if (path === "/repos/org/api") return Response.json({ id: 1, full_name: "org/api" });
    if (path.endsWith("issues/11"))
      return Response.json({
        number: 11,
        state: completed ? "closed" : "open",
        state_reason: completed ? "completed" : null,
      });
    if (path.endsWith("/events")) return Response.json([]);
    if (path === "/graphql")
      return Response.json({
        data: {
          repository: {
            databaseId: 2,
            issue: {
              number: 5,
              closedByPullRequestsReferences: { pageInfo: { hasNextPage: false }, nodes: [] },
            },
          },
        },
      });
    if (path.endsWith("/branches") || path.endsWith("/pulls")) return Response.json([]);
    if (path.endsWith("issues/5")) return Response.json(issue);
    if (path.endsWith("commits/main")) return Response.json({ sha });
    if (path.endsWith("permission")) return Response.json({ permission: "write", user });
    return Response.json({ id: 2, full_name: "org/web", default_branch: "main" });
  };
  const run = () =>
    work(q, {
      appId: 1,
      token: async () => "test",
      engine: async () => assert.fail(),
      request,
      env,
      publish: async (opts) => {
        await opts.authorize();
        published++;
        return { tree: sha, url: "https://github.com/org/web/pull/7" };
      },
    });
  await run();
  assert.equal(q.get(job)?.status, "queued");
  assert.equal(q.get(job)?.attempt, 0);
  assert.equal(q.cost(), 0);
  assert.equal(published, 0);
  q.db.prepare("UPDATE work SET created=created-900000,until=0 WHERE id=?").run(job);
  await run();
  assert.equal(q.get(job)?.status, "queued");
  assert.equal(q.get(job)?.attempt, 0);
  completed = true;
  assert.ok((q.get(job)?.until ?? 0) > Date.now());
  hint(q, "issues", { repository: { id: 1, full_name: "org/api" }, issue: { number: 11 } });
  await duePlans(q, env, request);
  assert.equal(q.get(job)?.until, 0);
  await run();
  assert.equal(q.get(job)?.status, "done");
  assert.equal(published, 1);
});
test("It's a Plan delivers only mapped feedback and retries independently", async () => {
  using fixture = setup({
    notifications: [
      { id: "PLAN", type: "itsaplan", issue: 5, ticket: "QA-1", events: ["waiting"] },
    ],
  });
  const { q } = fixture;
  for (const number of [4, 5]) {
    q.enqueue("triage", { number }, String(number));
    const job = q.claim();
    assert.ok(job);
    q.finish(job, "waiting", { number });
  }
  assert.equal(q.deliveries().length, 1);
  const deliveries: string[] = [];
  const run = () =>
    work(q, {
      appId: 1,
      token: async () => assert.fail(),
      engine: async () => assert.fail(),
      env: { HEXYBOT_NOTIFY_PLAN: "https://plan.example.test/comment", HEXYBOT_PLAN_PLAN: "fake" },
      request: async (_, init) => {
        const body = JSON.parse(String(init?.body));
        assert.equal(new Headers(init?.headers).get("authorization"), "Bearer fake");
        assert.equal(body.ticket, "QA-1");
        assert.match(body.text, /Waiting for an owner.*#5/);
        deliveries.push(body.delivery);
        return new Response(null, { status: deliveries.length === 1 ? 503 : 204 });
      },
    });
  await run();
  assert.equal(q.deliveries()[0]?.status, "queued");
  q.db.prepare("UPDATE work SET until=0 WHERE kind='notify'").run();
  await run();
  assert.equal(q.deliveries()[0]?.status, "done");
  assert.equal(deliveries[0], deliveries[1]);
});
test("a CI transition on one step is reported while the parent stays blocked", async () => {
  using fixture = setup({
    linked,
    notifications: [{ id: "CI", type: "webhook", events: ["checks_failed", "checks_passed"] }],
  });
  const { q } = fixture;
  const step = { id: "types", action: "fix-ci", sha };
  const report = { issue: 5, status: "blocked", steps: [step] };
  q.recordSnapshot(q.snapshot(), report);
  q.recordSnapshot(q.snapshot(), report);
  q.recordSnapshot(q.snapshot(), { ...report, steps: [{ ...step, action: "ready-for-human" }] });
  assert.deepEqual(
    q
      .deliveries()
      .map((d) => d.event)
      .sort(),
    ["checks_failed", "checks_passed"],
  );
});

test("reject a root issue that depends on itself and misspelled delivery filters", () => {
  assert.throws(() =>
    policy({
      ...config,
      linked: {
        issue: 5,
        gates: ["self"],
        steps: [{ id: "self", repo: config.repo, repoId: 2, issue: 5, needs: [] }],
      },
    }),
  );
  assert.throws(() => policy({ ...config, notifications: [{ ...notifications[0], issues: [5] }] }));
});
test("a mismatched repository or revoked access cannot release a gate", async () => {
  using fixture = setup({ linked: { ...linked, steps: [api] } });
  const { q } = fixture;
  const pull = {
    number: 11,
    state: "closed",
    merged: true,
    head: { sha },
    base: { ref: "main", repo: { id: 1 } },
  };
  assert.equal((await track(q, env, async () => Response.json(pull))).gatesPassed, true);
  pull.base.repo.id = 99;
  assert.equal((await track(q, env, async () => Response.json(pull))).gatesPassed, false);
  assert.equal((await track(q, {}, async () => assert.fail())).gatesPassed, false);
});

import { acceptDispatch } from "../src/automation/dispatch.ts";
import { pilot, refreshPlans } from "../src/automation/linked.ts";

const remote = { id: "api", repo: "org/api", repoId: 1, issue: 11, needs: [], dispatch: 9 };
const firstPlan = { issue: 5, gates: ["api"], steps: [remote] };
const secondPlan = {
  issue: 6,
  gates: ["api"],
  steps: [{ ...remote, dispatch: undefined, issue: 12 }],
};
test("plans isolate gates and snapshots, signed peer delivery rechecks and deduplicates target intake", async () => {
  using source = setup({ linked: [firstPlan, secondPlan] });
  using target = setup({
    repo: "org/api",
    repoId: 1,
    installation: 9,
    acceptDispatch: [{ installation: 7, repoId: 2, root: 5, issue: 11 }],
  });
  const key = "x".repeat(48);
  const outbound = {
    ...env,
    HEXYBOT_PEER_9_1: "https://api.example.test/dispatch",
    HEXYBOT_DISPATCH_7_2_9_1: key,
  };
  let deliveries = 0,
    changed = false;
  const read: typeof fetch = async (url) => {
    const path = String(url);
    if (path.endsWith("/api")) return Response.json({ id: 1, full_name: "org/api" });
    if (path.endsWith("/web")) return Response.json({ id: 2, full_name: "org/web" });
    if (path.endsWith("/5")) return Response.json({ number: 5, state: "open" });
    if (path.endsWith("/12"))
      return Response.json({ number: 12, state: "closed", state_reason: "completed" });
    return Response.json({
      id: 111,
      number: 11,
      user: { id: 4, type: "User" },
      state: "open",
      title: changed ? "edited" : "work",
      body: "test",
    });
  };
  let message = "",
    signature = "";
  const send: typeof fetch = async (url, init) => {
    if (init?.method !== "POST") return read(url, init);
    deliveries++;
    message = String(init.body);
    signature = new Headers(init.headers).get("x-hexybot-signature") ?? "";
    await acceptDispatch(target.q, message, signature, outbound, async () => "target", read);
    return new Response(null, { status: 202 });
  };
  await pilot(source.q, outbound, send);
  assert.equal(target.q.list().length, 0);
  assert.equal(source.q.snapshot(5).sequence, 0);
  assert.equal(deliveries, 1);
  deliveries = 0;
  await refreshPlans(source.q, outbound, send);
  await refreshPlans(source.q, outbound, send);
  assert.equal(source.q.snapshot(5).report.gatesPassed, false);
  assert.equal(source.q.snapshot(6).report.gatesPassed, true);
  assert.equal(deliveries, 1);
  assert.equal(target.q.list()[0]?.kind, "triage");
  await acceptDispatch(target.q, message, signature, outbound, async () => "target", read);
  assert.equal(target.q.list().length, 1);
  await assert.rejects(
    acceptDispatch(target.q, `${message} `, signature, outbound, async () => "target", read),
  );
  changed = true;
  await assert.rejects(
    acceptDispatch(target.q, message, signature, outbound, async () => "target", read),
  );
  assert.throws(() => policy({ ...config, linked: [firstPlan, firstPlan] }));
});
test("Figma REST renews the scoped grant once for concurrent reads and limits node context", async () => {
  const p = policy({
    ...config,
    diagnostics: [{ service: "figma", file: "ABC", node: "1:2", required: true }],
  });
  const secrets = {
    HEXYBOT_FIGMA_CLIENT_ID: "client",
    HEXYBOT_FIGMA_CLIENT_SECRET: "secret",
    HEXYBOT_FIGMA_REFRESH_TOKEN: "refresh",
  };
  let refreshes = 0;
  const read: typeof fetch = async (url, init) => {
    if (String(url).endsWith("/oauth/refresh")) {
      refreshes++;
      assert.equal(String(init?.body), "refresh_token=refresh");
      return Response.json({ access_token: "temporary", expires_in: 3600 });
    }
    assert.equal(new Headers(init?.headers).get("authorization"), "Bearer temporary");
    assert.equal(new URL(String(url)).searchParams.get("ids"), "1:2");
    return Response.json({
      nodes: {
        "1:2": {
          document: { id: "1:2", name: "Card", type: "FRAME", children: [], private: "omitted" },
        },
      },
    });
  };
  const run = () =>
    contextFor(p, "https://figma.com/design/ABC/project?node-id=1-2", secrets, read);
  const data = JSON.stringify(await Promise.all([run(), run()]));
  assert.match(data, /Card/);
  assert.doesNotMatch(data, /omitted|temporary/);
  assert.equal(refreshes, 1);
});
test("backlinks require both repositories to be public and appear in the approval preview", async () => {
  using fixture = setup({
    linked: {
      issue: 5,
      gates: [],
      steps: [
        {
          id: "backend",
          repo: "org/api",
          repoId: 1,
          needs: [],
          create: { title: "Add estimates", body: "test", backlink: true },
        },
      ],
    },
  });
  let hidden = true;
  const request: typeof fetch = async (url) =>
    Response.json(
      String(url).endsWith("/5")
        ? { number: 5, state: "open", updated_at: "v1" }
        : String(url).endsWith("/web")
          ? { id: 2, full_name: "org/web", visibility: hidden ? "private" : "public" }
          : { id: 1, full_name: "org/api", visibility: "public" },
    );
  const preview = () => prerequisite(fixture.q, "backend", undefined, env, request);
  await assert.rejects(preview());
  hidden = false;
  assert.match(JSON.stringify((await preview()).preview), /github.com\/org\/web\/issues\/5/);
});

test("a preapproved bot-created prerequisite routes by exact content and waits for its own gate", async () => {
  const { digest } = await import("../src/core.ts");
  const content = digest(["Estimate", "Contract"]);
  using source = setup({
    linked: {
      ...firstPlan,
      steps: [
        { ...remote, needs: ["migration"] },
        { id: "migration", repo: "org/api", repoId: 1, issue: 12, needs: [] },
      ],
    },
  });
  using target = setup({
    repo: "org/api",
    repoId: 1,
    installation: 9,
    acceptDispatch: [{ installation: 7, repoId: 2, root: 5, content, bot: 88 }],
  });
  const secrets = {
    ...env,
    HEXYBOT_PEER_9_1: "https://api.example.test/dispatch",
    HEXYBOT_DISPATCH_7_2_9_1: "x".repeat(48),
  };
  let released = false,
    body = "wrong",
    posts = 0;
  const read: typeof fetch = async (url) => {
    const path = String(url);
    if (path.endsWith("/api")) return Response.json({ id: 1, full_name: "org/api" });
    if (path.endsWith("/web")) return Response.json({ id: 2, full_name: "org/web" });
    if (path.endsWith("/5")) return Response.json({ number: 5, state: "open" });
    if (path.endsWith("/12"))
      return Response.json({
        number: 12,
        state: released ? "closed" : "open",
        state_reason: "completed",
      });
    return Response.json({
      id: 111,
      number: 11,
      user: { id: 88, type: "Bot" },
      state: "open",
      title: "Estimate",
      body,
    });
  };
  const run = () =>
    refreshPlans(source.q, secrets, async (url, init) => {
      if (init?.method !== "POST") return read(url, init);
      posts++;
      await acceptDispatch(
        target.q,
        String(init.body),
        new Headers(init.headers).get("X-HexyBot-Signature") ?? "",
        secrets,
        async () => "test",
        read,
      );
      return new Response(null, { status: 202 });
    });
  await run();
  assert.equal(posts, 0);
  released = true;
  await run();
  assert.equal(target.q.list().length, 0);
  body = "Contract";
  await run();
  assert.equal(target.q.list().length, 1);
});

test("reject cycles between gated roots while allowing observation of another plan", () => {
  const plan = (issue: number, other: number) => ({
    issue,
    gates: ["other"],
    steps: [{ id: "other", repo: "org/web", repoId: 2, issue: other, needs: [] }],
  });
  const a = plan(5, 6),
    b = plan(6, 5);
  assert.throws(() => policy({ ...config, linked: [a, b] }));
  assert.doesNotThrow(() => policy({ ...config, linked: [a, { ...b, gates: [] }] }));
});

import { addPlan, duePlans, hint, plans } from "../src/automation/linked.ts";
import { receive } from "../src/automation/service.ts";

const shared = (issue: number) => ({ issue, gates: ["api"], steps: [api] });
test("tracking capacity, immutable stored plans, shared reads, archive and signed event wakeups", async () => {
  using site = setup({
    tracking: { maxPlans: 2, maxSteps: 2, activeSeconds: 60, idleSeconds: 600 },
  });
  const { q } = site;
  addPlan(q, shared(5));
  addPlan(q, shared(6));
  addPlan(q, shared(5));
  assert.throws(() => addPlan(q, shared(7)));
  assert.throws(() => addPlan(q, { ...shared(5), gates: [] }));
  let reads = 0;
  const request: typeof fetch = async () => {
    reads++;
    return Response.json({
      number: 11,
      state: "closed",
      merged: true,
      head: { sha },
      base: { repo: { id: 1 }, ref: "main" },
    });
  };
  await duePlans(q, env, request);
  assert.equal(reads, 1);
  assert.equal(q.snapshot(5).archived, true);
  assert.equal((await duePlans(q, env, request)).length, 0);
  addPlan(q, shared(7));
  assert.equal(plans(q).length, 3);
  const event = {
    installation: { id: 7 },
    repository: { id: 1, full_name: "org/api" },
    pull_request: { number: 11 },
  };
  const body = Buffer.from(JSON.stringify(event));
  const secret = "s".repeat(32);
  assert.throws(() => receive(q, "pull_request", body, "bad", secret));
  assert.equal(q.snapshot(5).archived, true);
  receive(
    q,
    "pull_request",
    body,
    `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`,
    secret,
  );
  assert.equal((await duePlans(q, env, request)).length, 3);
  assert.equal(reads, 2);
  assert.equal(q.cost(), 0);
});
test("tracking defaults allow 25 roots and budgets stop outbound calls before sending", async () => {
  const linked = Array.from({ length: 25 }, (_, i) => shared(i + 5));
  assert.throws(() => policy({ ...config, linked: [...linked, shared(30)] }));
  using site = setup({
    linked,
    tracking: { readsPerHour: 1, writesPerDay: 1, modelMicrosPerDay: 50, callMicros: 50 },
  });
  const { q } = site;
  let reads = 0;
  const request: typeof fetch = async () => {
    reads++;
    return Response.json({
      number: 11,
      state: "closed",
      merged: false,
      head: { sha },
      base: { repo: { id: 1 }, ref: "main" },
    });
  };
  await refreshPlans(q, env, request);
  assert.equal(reads, 1);
  await track(q, env, request, 5);
  assert.equal(reads, 1);
  assert.equal(q.snapshot(5).report.gatesPassed, false);
  q.writeAttempt();
  assert.throws(() => q.writeAttempt());
  q.reservePanelTest();
  assert.throws(() => q.reservePanelTest());
});
test("idle reconciliation backs off, unrelated hints do not wake it", async () => {
  using site = setup({ linked: shared(5), tracking: { activeSeconds: 60, idleSeconds: 600 } });
  const { q } = site;
  const request: typeof fetch = async () =>
    Response.json({
      number: 11,
      state: "closed",
      merged: false,
      head: { sha },
      base: { repo: { id: 1 }, ref: "main" },
    });
  await duePlans(q, env, request);
  assert.equal((await duePlans(q, env, request)).length, 0);
  await track(q, env, request);
  assert.ok(q.snapshot(5).nextAt > Date.now() + 500000);
  assert.equal(
    hint(q, "check_run", { repository: { id: 1 }, check_run: { head_sha: "b".repeat(40) } }),
    false,
  );
  assert.equal(hint(q, "check_run", { repository: { id: 1 }, check_run: { head_sha: sha } }), true);
  assert.equal((await duePlans(q, env, request)).length, 1);
});
test("signed issue openings select only owner-approved templates", () => {
  using site = setup({
    tracking: { templates: [{ label: "needs-api", steps: [api], gates: ["api"] }] },
  });
  const { q } = site;
  const key = "a".repeat(36);
  const open = (id: number) => {
    const body = Buffer.from(
      JSON.stringify({
        installation: { id: 7 },
        repository: { id: 2, full_name: "org/web" },
        action: "opened",
        sender: { id, type: "User" },
        issue: {
          state: "open",
          number: 7,
          user: { id, type: "User" },
          labels: [{ name: "needs-api" }],
        },
      }),
    );
    receive(
      q,
      "issues",
      body,
      `sha256=${createHmac("sha256", key).update(body).digest("hex")}`,
      key,
    );
  };
  open(4);
  assert.equal(plans(q).length, 0);
  open(1);
  open(1);
  assert.equal(plans(q).length, 1);
});
test("a webhook during observation invalidates the batch and survives restart", async () => {
  const dir = mkdtempSync(join(tmpdir(), "hexy-event-"));
  const open = () => new Queue(join(dir, "tasks"), policy(config), "x".repeat(40));
  let q = open();
  try {
    addPlan(q, shared(5));
    addPlan(q, shared(6));
    const reports = await duePlans(q, env, async () => {
      hint(q, "pull_request", { repository: { id: 1 }, pull_request: { number: 11 } });
      return Response.json({
        number: 11,
        state: "closed",
        merged: true,
        head: { sha },
        base: { repo: { id: 1 }, ref: "main" },
      });
    });
    assert.equal(
      reports.some((r) => r.gatesPassed),
      false,
    );
    q.close();
    q = open();
    assert.equal(plans(q).length, 2);
    assert.equal(
      (await duePlans(q, env, async () => new Response(null, { status: 403 }))).length,
      2,
    );
    assert.equal(q.snapshot(5).report.gatesPassed, false);
  } finally {
    q.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
test("custom capacity accommodates hundreds of roots independently of workers", () => {
  const batch = Array.from({ length: 200 }, (_, i) => shared(i + 100));
  const elevated = policy({
    ...config,
    linked: batch,
    tracking: { maxPlans: 200, maxSteps: 200, workers: 2 },
  });
  assert.equal(elevated.tracking.workers, 2);
  for (const tracking of [
    { workers: 0 },
    { activeSeconds: 10 },
    { maxPlans: 1001 },
    { callMicros: 50 },
    { maxStep: 1 },
  ])
    assert.throws(() => policy({ ...config, tracking }));
});

test("native issue relationships wake the local root or ticket without importing another repository's numbers", () => {
  using site = setup({
    linked: [
      {
        issue: 5,
        gates: [],
        steps: [{ id: "one", repo: "org/web", repoId: 2, issue: 9, needs: [] }],
      },
      shared(6),
    ],
  });
  const { q } = site;
  const source = { installation: { id: 7 }, repository: { id: 2, full_name: "org/web" } };
  for (const [event, body] of [
    [
      "issue_dependencies",
      {
        action: "blocked_by_added",
        blocked_issue: { number: 5 },
        blocking_issue: { number: 6 },
        blocking_issue_repo: { id: 8 },
      },
    ],
    [
      "sub_issues",
      {
        action: "sub_issue_removed",
        parent_issue: { number: 9 },
        sub_issue: { number: 6 },
        sub_issue_repo: { id: 8 },
      },
    ],
    ["issue_relates_to", { action: "relates_to_added", issue: { number: 5 } }],
    [
      "issue_relates_to",
      { action: "relates_to_removed", issue: { number: 7 }, related_issue: { number: 9 } },
    ],
  ] as const) {
    const before = q.snapshot(5).generation;
    assert.equal(hint(q, event, { ...source, ...body }), true);
    assert.equal(q.snapshot(5).generation, before + 1);
    assert.equal(q.snapshot(6).generation, 0);
  }
  assert.equal(q.list().length, 0);
  assert.equal(plans(q).length, 2);
});
test("workflow completion only wakes a tracked revision, including job payloads without PR numbers", async () => {
  using site = setup({ linked: shared(5) });
  const { q } = site;
  await track(q, env, async () =>
    Response.json({
      number: 11,
      state: "closed",
      merged: false,
      head: { sha },
      base: { repo: { id: 1 }, ref: "main" },
    }),
  );
  for (const name of ["workflow_job", "workflow_run"]) {
    const payload = (head_sha: string) => ({
      repository: { id: 1, full_name: "org/api" },
      action: "completed",
      [name]: { head_sha, pull_requests: [{ number: 11 }] },
    });
    assert.equal(hint(q, name, payload("b".repeat(40))), false);
    assert.equal(hint(q, name, payload(sha)), true);
  }
});

test("chat and mapped tickets name the next actor and distinguish a step from the plan", async () => {
  const { statusText } = await import("../src/automation/notifications.ts");
  assert.match(statusText("draft"), /draft ready for review.*maintainer.*required CI/i);
  assert.match(statusText("checks_failed"), /checks failed.*author.*job/i);
  assert.match(statusText("changes_requested"), /author.*review/i);
  assert.match(statusText("blocked"), /owner.*prerequisite/i);
  assert.match(statusText("merged"), /plan.*merged|merged.*plan/i);
  assert.doesNotMatch(statusText("step_merged"), /plan complete/i);
  assert.doesNotMatch(statusText("done"), /merged|ready for QA|issue closed/i);
  assert.throws(() => statusText("unknown"));
});
