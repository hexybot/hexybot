import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { dashboard } from "../src/automation/dashboard.ts";
import { policy } from "../src/automation/policy.ts";
import { Queue } from "../src/automation/queue.ts";

test("installation schema exposes the approved pilot settings", () => {
  const schema = JSON.parse(readFileSync("schema/installation.json", "utf8"));
  for (const key of [
    "explore",
    "revisions",
    "buildRepair",
    "contextPaths",
    "deletePaths",
    "draftReviewers",
    "securityUpdate",
    "knowledge",
  ])
    assert.ok(schema.properties[key], key);
  const conf = {
    repo: "org/pilot",
    repoId: 3,
    installation: 1,
    owners: [333],
    enabled: true,
    mode: "approval",
    paths: Array.from({ length: 20 }, (_, i) => `src/f${i}.ts`),
    maxCalls: 8,
    check: ["node", "--test"],
    image: `node@sha256:${"a".repeat(64)}`,
    explore: 3,
    revisions: 2,
    buildRepair: true,
    contextPaths: ["test/"],
  };
  assert.equal(policy(conf).paths.length, schema.properties.paths.maxItems);
  for (const extra of [
    { explore: 5 },
    { maxCalls: 5 },
    { buildRepair: true, revisions: 0 },
    { mode: "automatic" },
    { paths: [...conf.paths, "extra.ts"] },
  ])
    assert.throws(() => policy({ ...conf, ...extra }));
});

test("opposing tenants isolate usage, sessions and controls through pause, restart and purge", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "hexy-tenants-"));
  const file = join(dir, "db");
  function open(n: number) {
    return new Queue(
      file,
      policy({
        repo: `org/tenant-${n}`,
        repoId: n,
        installation: n,
        owners: [33],
        enabled: true,
        mode: "triage",
        maxCalls: n,
      }),
      String(n).repeat(40),
    );
  }
  const a = open(1),
    b = open(2);
  t.after(() => {
    a.close();
    b.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const input = { number: 1 };
  const first = a.enqueue("question", input, "same"),
    second = b.enqueue("question", input, "same");
  const x = a.claim(),
    y = b.claim();
  assert.ok(x && y);
  a.reserve(x);
  b.reserve(y);
  a.agentSession(x, "key", "private-A");
  assert.equal(b.agentSession(y, "key"), undefined);
  assert.throws(() => b.cancel(first));
  assert.throws(() => b.guard(x));
  assert.throws(() => a.reserve(x));
  a.stop();
  assert.throws(() => a.guard(x));
  b.reserve(y);
  b.finish(y, "done", {});
  const reopened = open(1);
  try {
    assert.ok(reopened.stopped());
    reopened.purge();
    assert.equal(reopened.cost(), 0);
    assert.equal(b.cost(), 2);
    assert.equal(b.get(second)?.status, "done");
    assert.equal(reopened.get(second), undefined);
    const secret = "b".repeat(40);
    const page = dashboard(
      b,
      secret,
      `Basic ${Buffer.from(`operator:${secret}`).toString("base64")}`,
    );
    assert.ok(page?.includes(second));
    assert.ok(!page?.includes(first) && !page?.includes("private-A"));
  } finally {
    reopened.close();
  }
});

test("gateway records only valid provider token counts at configured model rates", async (t) => {
  const { chat } = await import("../src/review.ts");
  const { accounting } = await import("../src/automation/usage.ts");
  const dir = mkdtempSync(join(tmpdir(), "hexy-cost-"));
  const q = new Queue(
    join(dir, "db"),
    policy({
      repo: "org/billing",
      repoId: 2,
      installation: 1,
      owners: [33],
      enabled: true,
      mode: "triage",
      maxCalls: 3,
    }),
    "s".repeat(40),
  );
  t.after(() => {
    q.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const record = accounting(q, JSON.stringify({ "openai/example": { input: 2, output: 8 } }));
  const response = (tokens: number) => async () =>
    Response.json({
      usage: { prompt_tokens: tokens, completion_tokens: 50 },
      choices: [{ finish_reason: "stop", message: { content: "answer" } }],
    });
  for (const tokens of [100, -1]) {
    const run = chat(
      { provider: "openai", model: "example" },
      "fixture-key",
      response(tokens),
      record,
    );
    await run("private-system", "private-data", AbortSignal.timeout(1000));
  }
  const secret = "x".repeat(32);
  const html = dashboard(
    q,
    secret,
    `Basic ${Buffer.from(`operator:${secret}`).toString("base64")}`,
  );
  assert.ok(html);
  assert.match(html, /openai\/example/);
  assert.match(html, /0.000600/);
  assert.doesNotMatch(html, /private-|fixture-key/);
  q.stop();
  q.purge();
  assert.equal(q.db.prepare("select count(*) n from usage").get()?.n, 0);
});
