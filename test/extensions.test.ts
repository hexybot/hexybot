import assert from "node:assert/strict";
import { test } from "node:test";
import { snapshot } from "../src/core.ts";
import { planKnowledge, research } from "../src/knowledge/index.ts";
import { LookupLimit, SearchCache, search, searchOptions } from "../src/knowledge/search.ts";

const scope = { ownerId: 12, repoId: 7, private: true };
const diff = snapshot([
  { path: "src/a.ts", patch: "@@ -0,0 +1,2 @@\n+import 'react';\n+if (enabled = true) {}" },
]);
const policy = {
  ownerId: 12,
  repositories: { 7: {} },
  sources: { docs: { kind: "web", package: "react", domains: ["react.dev"], cacheSeconds: 300 } },
  defaults: { search: "docs" },
};
test("restrict cached search by domain and suppress duplicate excerpts", async () => {
  const cache = new SearchCache();
  const load = (domains: string[]) =>
    research(
      planKnowledge(
        { ...policy, sources: { docs: { ...policy.sources.docs, domains } } },
        scope,
        "review",
        diff.files,
      ),
      { BRAVE_SEARCH_API_KEY: "fake" },
      async () =>
        Response.json({
          web: {
            results: [
              { url: "https://react.dev.fake.test", description: "wrong" },
              { url: "https://react.dev/docs", description: "correct" },
              { url: "https://example.test/docs", description: "different" },
            ],
          },
        }),
      cache,
    );
  assert.equal((await load(["react.dev"])).evidence[0]?.text, "correct");
  assert.equal((await load(["example.test"])).evidence[0]?.text, "different");
  assert.throws(() => load(["*"]));
});
test("built-in skills and changed-line diagnostics stay local", async () => {
  const plan = planKnowledge(
    {
      ...policy,
      sources: { a: { kind: "skill", builtin: "accessibility" }, b: { kind: "diagnostics" } },
      defaults: { a: "a", b: "b" },
    },
    scope,
    "review",
    diff.files,
  );
  const info = await research(plan, {}, async () => assert.fail(), undefined, diff);
  assert.match(JSON.stringify(info.evidence), /keyboard/);
  assert.match(JSON.stringify(info.evidence), /Condition assigns/);
});
test("scoped OAuth reads use separate credentials for renewal and resource access", async () => {
  const plan = planKnowledge(
    {
      ...policy,
      repositories: { 7: {} },
      sources: { page: { kind: "confluence", tasks: ["work"] } },
      defaults: { spec: "page" },
    },
    scope,
    "work",
  );
  const grant = {
    ownerId: 12,
    repoIds: [7],
    kind: "confluence",
    endpoint: "https://tools.test/mcp",
    tool: "get_page",
    arguments: { pageId: 123 },
    readOnly: true,
    oauth: {
      tokenUrl: "https://auth.test/token",
      clientId: "client",
      clientSecret: "sensitive",
      refreshToken: "offline",
    },
  };
  const calls: string[] = [];
  const result = await research(
    plan,
    { HEXYBOT_MCP_CONNECTIONS: JSON.stringify({ page: grant }) },
    async (url, init) => {
      calls.push(String(url));
      if (String(url).includes("auth.test")) return Response.json({ access_token: "temporary" });
      assert.equal(new Headers(init?.headers).get("authorization"), "Bearer temporary");
      assert.doesNotMatch(String(init?.body), /sensitive|offline/);
      const body = JSON.parse(String(init?.body));
      return body.id
        ? Response.json({
            jsonrpc: "2.0",
            id: body.id,
            result:
              body.id === 1
                ? { protocolVersion: "2025-11-25", capabilities: { tools: {} } }
                : { content: [{ type: "text", text: "Project handbook" }] },
          })
        : new Response(null, { status: 202 });
    },
  );
  assert.equal(calls.length, 4);
  assert.equal(result.evidence[0]?.text, "Project handbook");
});

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { authorizeForm, dashboard, githubAdmin } from "../src/automation/dashboard.ts";
import { ExtensionPanel } from "../src/automation/extensions.ts";
import { policy as parsePolicy } from "../src/automation/policy.ts";
import { Queue } from "../src/automation/queue.ts";

test("operator previews, reservations, health and approved reminders stay scoped", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "extensions-"));
  const ledger = new DatabaseSync(":memory:");
  t.after(() => {
    ledger.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const env = {
    HEXYBOT_KNOWLEDGE: JSON.stringify({
      ...policy,
      repositories: { 7: {}, 8: {} },
      sources: { docs: { ...policy.sources.docs, tasks: ["work"], paths: ["src/"] } },
    }),
    BRAVE_SEARCH_API_KEY: "private-value",
    HEXYBOT_SEARCH_BUDGET: JSON.stringify({ dailyMicros: 5, prices: { brave: 5 } }),
  };
  const create = (id: number) => {
    const q = new Queue(
      join(dir, id + ".db"),
      parsePolicy({
        repo: "org/repo",
        repoId: id,
        installation: 3,
        owners: [14],
        mode: "triage",
        maxCalls: 3,
        enabled: true,
      }),
      "a".repeat(40),
    );
    t.after(() => q.close());
    if (id === 7) {
      q.enqueue("draft", { number: 10 }, "example");
      const job = q.claim();
      assert.ok(job);
      q.draftOutcome(job, { result: "published", candidatesChecked: 2, phases: {} });
      q.finish(job, "done", { number: 10 });
    }
    const panel = new ExtensionPanel(q, env, ledger);
    const secret = "x".repeat(32);
    assert.match(
      dashboard(q, secret, githubAdmin, { admin: true, extensions: panel })!,
      /id="extensions"/,
    );
    assert.doesNotMatch(
      dashboard(q, secret, githubAdmin, { admin: false, extensions: panel })!,
      /id="extensions"/,
    );
    assert.throws(() =>
      authorizeForm(q, secret, githubAdmin, new URLSearchParams("token=invalid")),
    );
    return panel;
  };
  const a = create(7),
    b = create(8);
  assert.match(a.html(), /Brave Search/);
  assert.doesNotMatch(a.html(), /private-value/);
  const load = async (panel: ExtensionPanel, repoId: number) =>
    research(
      planKnowledge(JSON.parse(env.HEXYBOT_KNOWLEDGE), { ...scope, repoId }, "work"),
      env,
      async () =>
        Response.json({
          web: { results: [{ url: "https://react.dev/secret", description: "sensitive content" }] },
        }),
      panel.cache,
    );
  assert.equal((await load(a, 7)).usage[0]?.status, "used");
  assert.equal((await load(a, 7)).usage[0]?.status, "used");
  assert.equal((await load(b, 8)).usage[0]?.status, "limit");
  assert.match(a.html(), /1 cache hit/);
  assert.doesNotMatch(JSON.stringify(a.traces()), /sensitive|private-value|react.dev/);
  assert.match(JSON.stringify(a.traces()), /brave/);
  const act = (action: string, params: Record<string, string>) =>
    a.change(new URLSearchParams({ action, ...params }));
  for (const pr of ["1", "2", "3"]) act("feedback", { pr, topic: "retries", outcome: "confirmed" });
  assert.equal(a.profile().rules.length, 0);
  act("promote", { revision: a.revision() });
  assert.equal(a.profile().rules.length, 1);
  assert.equal(b.profile().rules.length, 0);
  assert.throws(() => act("promote", { revision: "stale" }));
  assert.match(a.html(), /Repository intelligence/);
  assert.match(a.html(), /1 published after multiple checks/);
  assert.doesNotMatch(b.html(), /1 published after multiple checks/);
  assert.match(a.html(), /#1 · retries/);
  assert.doesNotMatch(b.html(), /#1 · retries/);
  const previous = a.revision();
  act("feedback", { pr: "5", topic: "retries", outcome: "confirmed" });
  assert.throws(() => act("promote", { revision: previous }));
  act("forget", { pr: "1", topic: "retries" });
  assert.equal(a.profile().rules.length, 0);
  assert.doesNotMatch(a.html(), /#1 · retries/);
  act("feedback", { pr: "4", topic: "migration", outcome: "missed" });
  assert.match(a.html(), /Reproduce #4/);
  act("disable", { source: "docs" });
  assert.equal(
    a.filter(planKnowledge(JSON.parse(env.HEXYBOT_KNOWLEDGE), scope, "work")).entries.length,
    0,
  );
});

test("indexed passages keep line references and summarize the current head", async () => {
  const { selectContext, architecture } = await import("../src/drafts/context.ts");
  const content = "irrelevant data line\n".repeat(320) + "export function retryHandler() {}\n";
  const file = {
    path: "lib/app.ts",
    mode: "100644",
    sha: "a".repeat(40),
    bytes: Buffer.from(content),
  };
  const selected = selectContext(
    new Map([[file.path, file]]),
    ["lib/"],
    new Set(),
    "retryHandler",
    () => [],
  );
  assert.match(selected[0]!.content, /lines 321.*\nexport function retryHandler/);
  assert.ok(selected[0]!.content.length < 4096);
  assert.deepEqual(architecture("head", selected), {
    head: "head",
    modules: [{ path: file.path, symbols: ["retryHandler"] }],
  });
});
test("advisor reviews disagreements independently without adding unrelated locations", async () => {
  const { collect } = await import("../src/council.ts");
  const members = ["one", "two", "three"].map((profile) => ({
    profile,
    model: profile,
    secret: "KEY",
    provider: "openai" as const,
  }));
  const finding = {
    path: "src/a.ts",
    line: 2,
    title: "Regression",
    severity: "high",
    evidence: "Assignment loses state",
    suggestion: "Use comparison",
  };
  let seen = "";
  const firstPass: string[] = [];
  const votes = await collect(
    diff,
    members,
    (m) => async (sys, data) => {
      if (m.profile === "three") seen = sys + data;
      else firstPass.push(sys);
      return JSON.stringify({
        findings:
          m.profile === "two"
            ? []
            : m.profile === "three"
              ? [finding, { ...finding, line: 1 }]
              : [finding],
      });
    },
    undefined,
    true,
  );
  const { perspectives } = await import("../src/perspectives.ts");
  for (const focus of Object.values(perspectives))
    assert.ok(
      firstPass.some((prompt) => prompt.includes(focus)),
      focus,
    );
  assert.match(seen, /disputed/);
  assert.doesNotMatch(seen, /Assignment loses state/);
  assert.equal(votes[2]?.length, 1);
});
test("visual review sends only an explicit image pair to an enabled vision model", async () => {
  const { compare } = await import("../src/visual.ts");
  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=",
    "base64",
  );
  const env = {
    HEXYBOT_VISION_KEY: "synthetic",
    HEXYBOT_VISION_MODELS: '[{"model":"text"},{"model":"eyes","vision":true}]',
  };
  const call: typeof fetch = async (_, init) => {
    const body = JSON.parse(String(init?.body));
    assert.equal(body.model, "eyes");
    assert.equal(body.store, false);
    assert.equal(
      body.messages[1].content.filter((c: { type: string }) => c.type === "image_url").length,
      2,
    );
    return Response.json({
      choices: [
        { finish_reason: "stop", message: { content: '{"observation":"Button clips label"}' } },
      ],
    });
  };
  await assert.rejects(compare(png, png, {}, call));
  await assert.rejects(compare(Buffer.from("unexpected"), png, env, call));
  assert.equal(await compare(png, png, env, call), "Button clips label");
});

test("hosted reservations complete before network calls and report into a shared cache", async () => {
  const cache = new SearchCache();
  const events: string[] = [];
  let authorized = false;
  const hosted = cache.observe({
    reserve: async () => {
      await Promise.resolve();
      authorized = true;
      return 8;
    },
    record: async (source, status) => {
      events.push(source + ":" + status);
    },
  });
  const plan = planKnowledge(policy, scope, "review", diff.files);
  const env = { BRAVE_SEARCH_API_KEY: "test-key" };
  const first = await research(
    plan,
    env,
    async () => {
      assert.ok(authorized);
      return Response.json({
        web: { results: [{ description: "Current docs", url: "https://react.dev/docs" }] },
      });
    },
    hosted,
  );
  assert.equal(first.usage[0]?.status, "used");
  const second = await research(
    plan,
    env,
    async () => assert.fail("cache miss"),
    cache.observe({
      reserve: async () => assert.fail("cached lookup charged"),
      record: async (source, status) => {
        events.push(source + ":" + status);
      },
    }),
  );
  assert.equal(second.usage[0]?.status, "used");
  assert.deepEqual(events, ["brave:ok", "source.docs:used", "brave:hit", "source.docs:used"]);
});

test("additional search providers normalize and filter results without loading pages", async () => {
  const hit = {
    url: "https://react.dev/docs",
    description: "Safe release note",
    content: "Safe release note",
  };
  for (const [provider, key, url, payload] of [
    [
      "firecrawl",
      "FIRECRAWL_API_KEY",
      "https://api.firecrawl.dev/v2/search",
      { data: { web: [hit] } },
    ],
    [
      "serper",
      "SERPER_API_KEY",
      "https://google.serper.dev/search",
      { organic: [{ link: hit.url, snippet: hit.content }] },
    ],
    ["firecrawl", "FIRECRAWL_API_KEY", "https://api.firecrawl.dev/v2/search", { data: [hit] }],
    [
      "searxng",
      "SEARXNG_URL",
      "https://search.example.test/search?language=en",
      { results: [hit] },
    ],
    ["jina", "JINA_API_KEY", "https://s.jina.ai/react", { data: [hit] }],
    [
      "parallel",
      "PARALLEL_API_KEY",
      "https://api.parallel.ai/v1/search",
      { results: [{ url: hit.url, excerpts: [hit.content] }] },
    ],
    ["custom", "HEXYBOT_CUSTOM_SEARCH_URL", "https://search.example.test/api", { results: [hit] }],
  ] as const) {
    const plan = planKnowledge(
      { ...policy, sources: { docs: { ...policy.sources.docs, providers: [provider] } } },
      scope,
      "review",
      diff.files,
    );
    const report = await research(
      plan,
      { [key]: provider === "searxng" || provider === "custom" ? url : "fake-key" },
      async (u, init) => {
        assert.ok(String(u).toLowerCase().startsWith(url.toLowerCase()));
        assert.equal(init?.redirect, "error");
        return Response.json(payload);
      },
    );
    assert.deepEqual(report.usage[0]?.providers, [provider]);
    assert.equal(report.evidence[0]?.text, hit.content);
  }
});

test("hosted observation preserves the local spending guard and isolates recording failures", async () => {
  const cache = new SearchCache();
  let local = 0,
    hosted = 0;
  cache.monitor = {
    reserve: () => (local++ ? Infinity : 2),
    record: async () => {
      throw Error("logging down");
    },
  };
  const observed = cache.observe({
    reserve: () => {
      hosted++;
      return 3;
    },
    record: () => new Promise(() => {}),
  });
  const plan = planKnowledge(policy, scope, "review", diff.files);
  const request: typeof fetch = async () =>
    Response.json({
      web: { results: [{ url: "https://react.dev/docs", description: "current documentation" }] },
    });
  assert.equal(
    (await research(plan, { BRAVE_SEARCH_API_KEY: "test" }, request, observed.fresh())).usage[0]
      ?.status,
    "used",
  );
  assert.equal(
    (await research(plan, { BRAVE_SEARCH_API_KEY: "test" }, request, observed.fresh())).usage[0]
      ?.status,
    "limit",
  );
  assert.equal(hosted, 1);
});

test("cached search coalesces simultaneous provider calls", async () => {
  const cache = new SearchCache();
  let calls = 0;
  const plan = planKnowledge(policy, scope, "review", diff.files);
  const request: typeof fetch = async () => {
    calls++;
    await new Promise((resolve) => setTimeout(resolve, 10));
    return Response.json({
      web: { results: [{ url: "https://react.dev/docs", description: "shared documentation" }] },
    });
  };
  const run = () => research(plan, { BRAVE_SEARCH_API_KEY: "test" }, request, cache);
  const results = await Promise.all([run(), run()]);
  assert.deepEqual(results[0], results[1]);
  assert.equal(calls, 1);
});

test("a stalled hosted reservation is bounded by the lookup deadline", async () => {
  const cache = new SearchCache();
  cache.monitor = { reserve: () => new Promise(() => {}), record: () => {} };
  const controller = new AbortController();
  const abort = setTimeout(() => controller.abort(), 20);
  try {
    await assert.rejects(
      search(
        searchOptions({}),
        scope,
        "React",
        { BRAVE_SEARCH_API_KEY: "test" },
        () => async () => assert.fail("request without reservation"),
        cache,
        controller.signal,
      ),
      LookupLimit,
    );
  } finally {
    clearTimeout(abort);
  }
});

test("an advisor with two clean reviews is shown as skipped", async () => {
  const { collect, summarize } = await import("../src/council.ts");
  const members = ["one", "two", "three"].map((profile) => ({
    profile,
    model: profile,
    secret: "KEY",
    provider: "openai" as const,
  }));
  const calls: string[] = [];
  const votes = await collect(
    diff,
    members,
    (member) => async () => {
      calls.push(member.profile);
      return '{"findings":[]}';
    },
    undefined,
    true,
  );
  assert.deepEqual(calls, ["one", "two"]);
  assert.deepEqual(votes, [[], [], null]);
  const body = summarize(diff, members, votes);
  assert.match(body, /2 perspectives · 2 distinct model IDs/);
  assert.match(body, /`three` · skipped/);
});

test("rejected provider echoes stay out of queue activity, errors and traces", async () => {
  const dir = mkdtempSync(join(tmpdir(), "security-"));
  const q = new Queue(
    join(dir, "queue.db"),
    parsePolicy({
      repo: "org/repo",
      repoId: 7,
      installation: 3,
      owners: [14],
      mode: "triage",
      maxCalls: 3,
      enabled: true,
    }),
    "a".repeat(40),
  );
  try {
    const key = "synthetic-private-marker";
    const marker = Buffer.from(key).toString("base64");
    const env = { HEXYBOT_KNOWLEDGE: JSON.stringify(policy), BRAVE_SEARCH_API_KEY: key };
    const panel = new ExtensionPanel(q, env);
    const plan = planKnowledge(policy, scope, "review", diff.files);
    const result = await research(
      plan,
      env,
      async () =>
        Response.json({
          web: { results: [{ url: "https://react.dev/docs", description: marker }] },
        }),
      panel.cache,
    );
    assert.equal(result.usage[0]?.status, "rejected");
    const failure = await research(
      plan,
      env,
      async () => {
        throw new Error(marker);
      },
      panel.cache,
    );
    assert.equal(failure.usage[0]?.status, "unavailable");
    const rows = q.db.prepare("SELECT * FROM extension_events").all();
    assert.match(JSON.stringify(rows), /rejected/);
    const serialized = JSON.stringify([rows, panel.traces(), panel.html(), failure, result]);
    for (const value of [marker, key]) assert.ok(!serialized.includes(value));
  } finally {
    q.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
