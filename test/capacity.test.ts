import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { Deferred, nextOpen } from "../src/automation/capacity.ts";
import { managedEngine } from "../src/automation/gateway.ts";
import { policy } from "../src/automation/policy.ts";
import { Queue } from "../src/automation/queue.ts";

const base = {
  repo: "org/project",
  repoId: 1,
  installation: 2,
  owners: [3],
  enabled: true,
  mode: "triage",
  maxCalls: 10,
  provider: "openai",
  model: "one",
  profiles: {
    other: { provider: "command-code", model: "two", secret: "HEXYBOT_MODEL_KEY_OTHER" },
  },
};
const env = {
  OPENAI_API_KEY: "fixture",
  HEXYBOT_MODEL_KEY_OTHER: "fixture-other",
  HEXYBOT_TOKEN_RATES: JSON.stringify({
    "openai/one": { input: 1, output: 2 },
    "command-code/two": { input: 1, output: 1 },
  }),
};
const window = { zone: "Asia/Hong_Kong", start: "22:00", end: "06:00" };
function setup(t: TestContext, routing: unknown = {}, maxCalls = base.maxCalls) {
  const dir = mkdtempSync(join(tmpdir(), "capacity-"));
  const p = policy({ ...base, routing, maxCalls });
  const open = () => new Queue(join(dir, "db"), p, "s".repeat(40));
  const q = open();
  t.after(() => {
    q.close();
    rmSync(dir, { recursive: true, force: true });
  });
  q.enqueue("triage", { number: 1 }, "one");
  const job = q.claim();
  assert.ok(job);
  const run = (queue = q, system = "system") =>
    managedEngine(queue, job, p.routes.triage, env)(
      system,
      "private",
      AbortSignal.timeout(3000),
      async () => {},
    );
  return { q, job, run, open };
}
const reply = (headers: Record<string, string> = {}) =>
  Response.json(
    {
      choices: [{ finish_reason: "stop", message: { content: "ok" } }],
      usage: { prompt_tokens: 100, completion_tokens: 50 },
    },
    { headers },
  );
test("overnight schedules use local time and defer without spending an attempt", async (t) => {
  const now = Date.parse("2026-12-19T12:00Z");
  t.mock.timers.enable({ apis: ["Date"], now });
  assert.equal(nextOpen(window, now), now + 7200000);
  assert.equal(nextOpen(window, now + 7200000), now + 7200000);
  assert.equal(nextOpen(window, now + 36000000), now + 93600000);
  const { q, run, job } = setup(t, { windows: { default: window } });
  await assert.rejects(run(), (e) => e instanceof Deferred && e.retryAt === now + 7200000);
  q.defer(job, now + 7200000);
  assert.equal(q.cost(), 0);
  assert.equal(q.get(job.id)?.attempt, 0);
  assert.equal(q.claim(), undefined);
});
test("low token window survives a second worker and redirects only to an approved alternative", async (t) => {
  const { q, run, open } = setup(t, { fallbacks: { default: ["other"] }, allowPaidFallback: true });
  const models: string[] = [];
  t.mock.method(globalThis, "fetch", async (_url: string, init: RequestInit) => {
    models.push(JSON.parse(String(init.body)).model);
    return reply({ "x-ratelimit-remaining-tokens": "2000", "x-ratelimit-reset-tokens": "1m" });
  });
  await run();
  const other = open();
  try {
    await run(other);
  } finally {
    other.close();
  }
  assert.deepEqual(models, ["one", "two"]);
  assert.equal(q.cost(), 2);
  assert.equal(q.health().alert, true);
});
test("monetary limits account for pending calls before dispatch", async (t) => {
  const { q, run } = setup(t, { dailyUsd: 0.01 });
  let release: (response: Response) => void = () => assert.fail();
  const pending = new Promise<Response>((resolve) => {
    release = resolve;
  });
  t.mock.method(globalThis, "fetch", async () => (await pending).clone());
  const first = run();
  await new Promise((resolve) => setImmediate(resolve));
  await assert.rejects(run(), Deferred);
  release(reply());
  await first;
  assert.equal(q.cost(), 1);
  await run();
  assert.equal(q.cost(), 2);
});

test("windows fail closed, track policy changes and handle the spring clock change", () => {
  const spring = Date.parse("2026-03-08T06:59Z");
  assert.equal(
    nextOpen({ zone: "America/New_York", start: "02:30", end: "04:00" }, spring),
    spring + 60000,
  );
  for (const routing of [
    { windows: { unknown: window } },
    { windows: { default: { ...window, start: "24:00" } } },
    { windows: { default: { ...window, zone: "Unknown/Zone" } } },
    { fallbacks: { default: ["other"] } },
    { fallbacks: { default: ["default"] }, allowPaidFallback: true },
    { taskUsd: -1 },
    { learn: "true" },
  ])
    assert.throws(() => policy({ ...base, routing }));
  assert.notEqual(
    policy(base).revision,
    policy({ ...base, routing: { windows: { default: window } } }).revision,
  );
});
test("prefer included usage, reauthorize after exhaustion and show only operator metadata", async (t) => {
  const { q, run } = setup(t, { included: ["other"], fallbacks: { default: ["other"] } });
  const seen: string[] = [];
  t.mock.method(globalThis, "fetch", async (_url: string, init: RequestInit) => {
    seen.push(JSON.parse(String(init.body)).model);
    return seen.length === 1 ? new Response("secret-body", { status: 402 }) : reply();
  });
  await run();
  await run();
  assert.deepEqual(seen, ["two", "one", "one"]);
  assert.equal(q.cost(), 3);
  assert.equal(q.spending().day, 400);
  const { dashboard } = await import("../src/automation/dashboard.ts");
  const pass = "a".repeat(32);
  const html = dashboard(q, pass, `Basic ${Buffer.from(`operator:${pass}`).toString("base64")}`);
  assert.ok(html);
  assert.match(html, /Fallback · exhausted/);
  assert.doesNotMatch(html, /secret-body|fixture|private/);
  q.stop();
  q.purge();
  for (const table of ["capacity", "inference"])
    assert.equal(q.db.prepare(`SELECT count(*) n FROM ${table}`).get()?.n, 0);
});
test("provider unavailability cools down the model, authentication failure never switches", async (t) => {
  const { q, run } = setup(t, { fallbacks: { default: ["other"] }, allowPaidFallback: true });
  const seen: string[] = [];
  t.mock.method(globalThis, "fetch", async (_url: string, init: RequestInit) => {
    seen.push(JSON.parse(String(init.body)).model);
    return new Response("", { status: seen.length === 1 ? 503 : 401 });
  });
  await assert.rejects(run());
  await assert.rejects(run());
  assert.deepEqual(seen, ["one", "two"]);
  assert.equal(q.cost(), 2);
});
test("protected capacity stays available for fixes", async (t) => {
  const { q, job, run } = setup(t, { reserveRequests: 3 });
  t.mock.method(globalThis, "fetch", async () =>
    reply({ "x-ratelimit-remaining-requests": "3", "x-ratelimit-reset-requests": "5m" }),
  );
  await run();
  await assert.rejects(run(), Deferred);
  job.payload.routeTask = "fix";
  await run();
  assert.equal(q.cost(), 2);
});
test("missing rates or a permanent task cap cannot start a paid call", async (t) => {
  const { q, job, run } = setup(t, { taskUsd: 0.001 });
  await assert.rejects(run(), /spending/);
  await assert.rejects(
    managedEngine(q, job, q.p.routes.triage, { OPENAI_API_KEY: "fixture" })(
      "",
      "",
      AbortSignal.timeout(3000),
      async () => {},
    ),
    /pricing/,
  );
  assert.equal(q.cost(), 0);
});
test("DeepSeek balance uses a fixed endpoint, no redirects and no prompt", async (t) => {
  const { balance } = await import("../src/automation/model-routing.ts");
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    assert.equal(url, "https://api.deepseek.com/user/balance");
    assert.equal(init.redirect, "error");
    assert.equal(init.body, undefined);
    return Response.json({
      is_available: false,
      balance_infos: [{ currency: "USD", total_balance: "0.00" }],
    });
  });
  assert.deepEqual(await balance("fixture", AbortSignal.timeout(3000)), {
    available: false,
    value: "USD 0.00",
  });
});

test("Codex subscription windows expire independently and reject invalid values", async () => {
  const { capacity } = await import("../src/provider-credentials.ts");
  const reset = Math.floor(Date.now() / 1000) + 4000;
  const h = capacity(
    new Headers({
      "x-codex-primary-used-percent": "97.5",
      "x-codex-primary-reset-at": String(reset),
      "x-codex-secondary-used-percent": "100",
      "x-codex-secondary-reset-at": String(reset + 1000),
      "x-codex-credits-balance": "4.50",
    }),
    true,
  );
  assert.equal(h.primary, 2.5);
  assert.equal(h.low, reset * 1000);
  assert.equal(h.blocked, (reset + 1000) * 1000);
  assert.equal(h.credits, "4.50");
  assert.equal(
    capacity(
      new Headers({
        "x-codex-primary-used-percent": "101",
        "x-codex-primary-reset-at": String(reset),
      }),
      true,
    ).blocked,
    0,
  );
});
for (const outcome of ["ok", "invalid-json", "refused"])
  test(`learning includes ${outcome} replies from failed jobs of the same tenant and task kind`, async (t) => {
    const { q, run } = setup(t, {
      fallbacks: { default: ["other"] },
      allowPaidFallback: true,
      learn: true,
    });
    for (let i = 0; i < 5; i++) {
      const id = q.enqueue("triage", { number: 10 + i }, String(i));
      q.db.prepare("UPDATE work SET status='failed' WHERE tenant=? AND id=?").run(q.p.tenant, id);
      q.db
        .prepare(
          "INSERT INTO inference VALUES(?,?,'triage','command-code/two','other',?,10,1,1,0,?,NULL)",
        )
        .run(q.p.tenant, id, Date.now(), outcome);
    }
    let model = "";
    t.mock.method(globalThis, "fetch", async (_url: string, init: RequestInit) => {
      model = JSON.parse(String(init.body)).model;
      return reply();
    });
    await run();
    assert.equal(model, "one");
  });

test("confirmed exhaustion skips the same key's backup and rechecks before dispatch", async (t) => {
  const { q, job } = setup(t);
  const profile = policy({
    ...base,
    backupModel: "spare",
    secrets: ["HEXYBOT_MODEL_KEY_A", "HEXYBOT_MODEL_KEY_B"],
  }).routes.triage;
  const seen: string[] = [];
  t.mock.method(globalThis, "fetch", async (_url: string, init: RequestInit) => {
    seen.push(JSON.parse(String(init.body)).model);
    return seen.length === 1 ? new Response("", { status: 402 }) : reply();
  });
  let checks = 0;
  await managedEngine(q, job, profile, {
    HEXYBOT_MODEL_KEY_A: "first",
    HEXYBOT_MODEL_KEY_B: "second",
  })("", "", AbortSignal.timeout(3000), async () => {
    checks++;
  });
  assert.deepEqual(seen, ["one", "one"]);
  assert.equal(checks, 2);
  assert.equal(q.cost(), 2);
});
test("gateway applies the same bounded role and context cards to the approved pool", async (t) => {
  const { run } = setup(t, {
    cards: { default: { tasks: ["draft"] }, other: { maxBytes: 10000 } },
    fallbacks: { default: ["other"] },
    allowPaidFallback: true,
  });
  t.mock.method(globalThis, "fetch", async (url: string) => {
    assert.match(String(url), /commandcode/);
    return reply();
  });
  assert.equal(await run(), "ok");
});
test("operator shows scoped first-pass completion and cost per completion without prompts", async (t) => {
  const { q, run, job } = setup(t, {
    cards: { default: { role: "compatibility", latencyMs: 321 } },
  });
  const panel = await import("../src/automation/dashboard.ts");
  t.mock.method(globalThis, "fetch", async () => reply());
  await run();
  q.db
    .prepare("UPDATE work SET status='done',attempt=1 WHERE tenant=? AND id=?")
    .run(q.p.tenant, job.id);
  const html = panel.dashboard(q, "x".repeat(40), panel.githubAdmin);
  assert.ok(html);
  assert.ok(
    html?.includes("Smoothed ms") &&
      html.includes("compatibility") &&
      html.includes("321") &&
      html.includes("First attempt") &&
      html.includes("USD per completion") &&
      html.includes("0.000200"),
  );
  assert.ok(!html.includes("private"));
});

test("approved escalation binds a distinct model at each revision and rejects indirect rerouting", () => {
  const raw = {
    ...base,
    mode: "approval",
    paths: ["a.ts"],
    image: `node@sha256:${"a".repeat(64)}`,
    check: ["test"],
    revisions: 1,
    repairLadder: ["other"],
  };
  const p = policy(raw);
  assert.equal(p.repairLadder?.[0]?.model, "two");
  assert.notEqual(p.revision, policy({ ...raw, repairLadder: undefined }).revision);
  for (const change of [
    { mode: "automatic" },
    { repairProfile: "other" },
    { draftWorkers: ["other"] },
    { revisions: 2 },
    { maxCalls: 1 },
    { repairLadder: ["default"] },
    { backupModel: "backup" },
    { routing: { included: ["default"], fallbacks: { other: ["default"] } } },
    {
      profiles: { other: { provider: "openai", model: "one", secret: "HEXYBOT_MODEL_KEY_OTHER" } },
    },
  ]) {
    assert.throws(() => policy({ ...raw, ...change }));
  }
});

test("draft learning attributes a regression and repair separately and ignores other tenants and unverified replies", async (t) => {
  const { q } = setup(
    t,
    { learn: true, fallbacks: { default: ["other"] }, allowPaidFallback: true },
    20,
  );
  const unpriced = { ...env, HEXYBOT_TOKEN_RATES: undefined };
  const { draftCalibration, recordVerdict } = await import("../src/automation/model-routing.ts");
  const seen: string[] = [];
  t.mock.method(globalThis, "fetch", async (_url: string, init: RequestInit) => {
    seen.push(JSON.parse(String(init.body)).model);
    return reply();
  });
  for (let i = 0; i < 5; i++) {
    const id = q.enqueue("draft", { number: i + 2 }, String(i + 30));
    const job = q.claim();
    assert.ok(job);
    const run = async (profile: typeof q.p.routes.draft) => {
      let row = "";
      await managedEngine(q, job, profile, unpriced, (n) => {
        row = n;
      })("system", "data", AbortSignal.timeout(1000), async () => {});
      return row;
    };
    const primary = await run(q.p.routes.draft);
    const other = q.p.routing?.fallbacks.default?.[0];
    assert.ok(other);
    const repair = await run(other);
    q.save(job, "key", "first", primary);
    recordVerdict(q, job, "regression");
    q.save(job, "key", "second", repair);
    recordVerdict(q, job, "verified");
    recordVerdict(q, job, "regression");
    await run(other);
    q.finish(job, "done", {});
    q.db
      .prepare(
        "INSERT INTO inference VALUES('other',?,'draft','openai/one','default',?,1,1,1,0,'verified',NULL)",
      )
      .run(id, Date.now());
  }
  assert.deepEqual(draftCalibration(q, "openai/one"), { samples: 5, passed: 0, quality: 0.4 });
  assert.deepEqual(draftCalibration(q, "command-code/two"), {
    samples: 5,
    passed: 5,
    quality: 0.9,
  });
  const panel = await import("../src/automation/dashboard.ts");
  const html = panel.dashboard(q, "x".repeat(40), panel.githubAdmin);
  assert.ok(html?.includes("Draft verification") && html.includes("0.40") && html.includes("0.90"));
  q.enqueue("draft", { number: 33 }, "final");
  const final = q.claim();
  assert.ok(final);
  await managedEngine(q, final, q.p.routes.draft, unpriced)(
    "system",
    "data",
    AbortSignal.timeout(1000),
    async () => {},
  );
  assert.equal(seen.at(-1), "two");
});

test("a full ladder checkpoint keeps its response identity through vacuum, reopening and repeated verification", async (t) => {
  const { q, open } = setup(t, { learn: true });
  const { recordVerdict, draftCalibration } = await import("../src/automation/model-routing.ts");
  q.enqueue("draft", { number: 44 }, "retry");
  const job = q.claim();
  assert.ok(job);
  t.mock.method(globalThis, "fetch", async () => reply());
  let response = "";
  const run = managedEngine(q, job, q.p.routes.draft, env, (id) => {
    response = id;
  });
  await run("system", "first", AbortSignal.timeout(2000), async () => {});
  await run("system", "second", AbortSignal.timeout(2000), async () => {});
  const patch = "1:" + "a".repeat(196608);
  q.save(job, "key", patch, response);
  q.db.exec("DELETE FROM inference WHERE rowid=1; VACUUM");
  const next = open();
  try {
    assert.equal(next.restore(job, "key"), patch);
    recordVerdict(next, job, "verified");
    recordVerdict(next, job, "regression");
    assert.deepEqual(draftCalibration(next, "openai/one"), { samples: 1, passed: 1, quality: 0.8 });
  } finally {
    next.close();
  }
});

test("v3 checkpoints upgrade without guessing an originating response", async (t) => {
  const { q, open } = setup(t, { learn: true });
  q.enqueue("draft", { number: 44 }, "legacy");
  const job = q.claim();
  assert.ok(job);
  q.save(job, "key", "original");
  q.db.exec(`DROP INDEX inference_response;
 ALTER TABLE inference DROP COLUMN response;
 ALTER TABLE checkpoints DROP COLUMN response;
 INSERT INTO inference VALUES('2/1','legacy','draft','openai/one','default',1,1,1,1,0,'ok');
 PRAGMA user_version=3;`);
  const next = open();
  try {
    assert.equal(next.restore(job, "key"), "original");
    const { recordVerdict } = await import("../src/automation/model-routing.ts");
    recordVerdict(next, job, "verified");
    assert.equal(next.db.prepare("SELECT result FROM inference").get()?.result, "ok");
    assert.equal(next.db.prepare("PRAGMA user_version").get()?.user_version, 4);
  } finally {
    next.close();
  }
});

test("each tool continuation reserves a separate inference and rechecks the daily limit", async (t) => {
  const { dispatchEngine } = await import("../src/automation/model-routing.ts");
  const { nextTurn } = await import("../src/agent-tools.ts");
  const { q, job } = setup(t, {}, 2);
  let checks = 0;
  const run = dispatchEngine(q, job, q.p.routes.triage, env, (_p, _observe, report) => async () => {
    const reserve = nextTurn.getStore();
    assert.ok(reserve);
    report(q.p.routes.triage, 20, 3);
    await reserve(200);
    report(q.p.routes.triage, 100, 6);
    await assert.rejects(reserve(300), Deferred);
    return "ok";
  });
  assert.equal(
    await run("", "", AbortSignal.timeout(3000), async () => {
      checks++;
    }),
    "ok",
  );
  assert.equal(checks, 3);
  assert.equal(q.cost(), 2);
  assert.deepEqual(
    q.db
      .prepare("SELECT input,output,result FROM inference ORDER BY rowid")
      .all()
      .map((r) => [r.input, r.output, r.result]),
    [
      [20, 3, "ok"],
      [100, 6, "ok"],
    ],
  );
});

test("refusals have a tenant-local outcome and never consume a fallback", async (t) => {
  const { q, run } = setup(t, { fallbacks: { default: ["other"] }, allowPaidFallback: true });
  const mock = t.mock.method(globalThis, "fetch", async () =>
    Response.json({ choices: [{ finish_reason: "stop", message: { refusal: "sensitive" } }] }),
  );
  await assert.rejects(run(), /declined/);
  assert.equal(mock.mock.callCount(), 1);
  assert.deepEqual(
    q.db
      .prepare("SELECT result FROM inference")
      .all()
      .map((r) => r.result),
    ["refused"],
  );
});

test("filtered and truncated replies stay distinct without spending a fallback", async (t) => {
  const { q, run } = setup(t, { fallbacks: { default: ["other"] }, allowPaidFallback: true });
  const reasons = ["content_filter", "length"];
  const mock = t.mock.method(globalThis, "fetch", async () =>
    Response.json({ choices: [{ finish_reason: reasons.shift() }] }),
  );
  await assert.rejects(run(), /declined/);
  await assert.rejects(run(), /output token limit/);
  assert.equal(mock.mock.callCount(), 2);
  assert.deepEqual(
    q.db
      .prepare("SELECT result FROM inference ORDER BY rowid")
      .all()
      .map((row) => row.result),
    ["filtered", "truncated"],
  );
  const panel = await import("../src/automation/dashboard.ts");
  const html = panel.dashboard(q, "x".repeat(40), panel.githubAdmin);
  assert.match(html ?? "", /Filtered.*Truncated/s);
});

for (const content of ['{"refusal":true}', "broken"])
  test(`capacity survives a returned ${content} reply`, async (t) => {
    const { q, run } = setup(t, { fallbacks: { default: ["other"] }, allowPaidFallback: true });
    const models: string[] = [];
    t.mock.method(globalThis, "fetch", async (_url: string, init: RequestInit) => {
      models.push(JSON.parse(String(init.body)).model);
      return Response.json(
        { choices: [{ finish_reason: "stop", message: { content } }] },
        { headers: { "x-ratelimit-remaining-tokens": "2000", "x-ratelimit-reset-tokens": "1m" } },
      );
    });
    await run(q, "Return JSON");
    assert.deepEqual(models, ["one"]);
    await run(q, "Return JSON");
    assert.deepEqual(models, ["one", "two"]);
  });

test("only an attributed verification can supersede a draft response diagnostic", async (t) => {
  const { q } = setup(t, { learn: true });
  const { recordVerdict, draftCalibration } = await import("../src/automation/model-routing.ts");
  q.enqueue("draft", { number: 2 }, "draft");
  const job = q.claim();
  assert.ok(job);
  const insert = q.db.prepare(
    "INSERT INTO inference VALUES(?,?,'draft','openai/one','default',?,1,1,1,0,?,?)",
  );
  for (const result of ["invalid-json", "refused"])
    insert.run(q.p.tenant, job.id, Date.now(), result, result);
  assert.equal(draftCalibration(q, "openai/one").samples, 0);
  q.save(job, "key", "candidate", "invalid-json");
  recordVerdict(q, job, "regression");
  assert.deepEqual(
    q.db
      .prepare("SELECT result FROM inference ORDER BY rowid")
      .all()
      .map((row) => row.result),
    ["regression", "refused"],
  );
});
