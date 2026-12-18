import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { contextFor } from "../src/automation/context.ts";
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
  ];
  const p = policy({ ...config, paths: ["workers/api.ts"], diagnostics: profiles });
  const tools: string[] = [];
  const request: typeof fetch = async (_, init) => {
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
  const tokens = { HEXYBOT_MCP_FIGMA: "a".repeat(32), HEXYBOT_MCP_CLOUDFLARE: "b".repeat(32) };
  await contextFor(p, "https://www.figma.com/design/ABC/page", tokens, request);
  assert.deepEqual(tools, ["design", "health"]);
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
  let writes = 0;
  const request: typeof fetch = async (url, init) => {
    if (init?.method === "POST") {
      writes++;
      return Response.json({ number: 17 }, { status: 201 });
    }
    if (String(url).endsWith("issues/5"))
      return Response.json({ number: 5, state: "open", updated_at: "v1" });
    return Response.json(
      String(url).endsWith("/api")
        ? { id: 1, full_name: "org/api" }
        : { id: 2, full_name: "org/web" },
    );
  };
  const tokens = { ...env, HEXYBOT_ISSUES_1: "write" };
  const preview = await prerequisite(fixture.q, "backend", undefined, tokens, request);
  assert.equal(writes, 0);
  assert.ok(preview.approval);
  await assert.rejects(prerequisite(fixture.q, "backend", "wrong", tokens, request));
  for (let i = 0; i < 2; i++)
    assert.equal(
      (await prerequisite(fixture.q, "backend", preview.approval, tokens, request)).number,
      17,
    );
  assert.equal(writes, 1);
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
  completed = true;
  q.db.prepare("UPDATE work SET until=0 WHERE id=?").run(job);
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
