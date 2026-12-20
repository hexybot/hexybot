import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { dashboard, githubAdmin } from "../src/automation/dashboard.ts";
import { repositoryGateway } from "../src/automation/gateway.ts";
import { githubLogin } from "../src/automation/operator-login.ts";
import { policy } from "../src/automation/policy.ts";
import { Queue } from "../src/automation/queue.ts";

function fixture(t: import("node:test").TestContext, enabled = true) {
  const dir = mkdtempSync(join(tmpdir(), "hexy-console-"));
  const q = new Queue(
    join(dir, "jobs.sqlite"),
    policy({
      repo: "octo/project",
      repoId: 123,
      installation: 456,
      owners: [789],
      enabled,
      maxCalls: 10,
      mode: "triage",
    }),
    "s".repeat(40),
  );
  t.after(() => {
    q.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return q;
}

test("a local operator gets a password entry point only on the configured loopback host", async (t) => {
  const q = fixture(t);
  const env = {
    HEXYBOT_APP_ID: "12",
    HEXYBOT_PRIVATE_KEY: "fake",
    HEXYBOT_WEBHOOK_SECRET: "w".repeat(40),
    HEXYBOT_DASHBOARD_PASSWORD: "p".repeat(40),
    CMD_API_KEY: "fixture",
  };
  const server = createServer((req, res) => site.handle(req, res));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    server.close();
  });
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const site = repositoryGateway(q, () => true, { ...env, HEXYBOT_PORT: String(address.port) });
  t.after(() => site.stop());
  const home = "http://127.0.0.1:" + address.port;
  const page = await fetch(home);
  assert.equal(page.status, 200);
  const body = await page.text();
  assert.match(body, /href="\/operator"/);
  assert.match(body, /Local operator/);
  assert.doesNotMatch(body, /GitHub session|operator\/login|octo\/project|ppppp/);
  assert.equal((await fetch(home + "/operator")).status, 401);
  const wrong = await new Promise((resolve, reject) =>
    request(home, { headers: { host: "untrusted.example" } }, (res) => {
      res.resume();
      resolve(res.statusCode);
    })
      .on("error", reject)
      .end(),
  );
  assert.equal(wrong, 404);
});

test("the console separates operational views and shows only applicable queue actions", (t) => {
  const q = fixture(t);
  const id = q.enqueue("triage", { number: 12, message: "sensitive fixture" }, "one");
  const admin = () =>
    dashboard(q, "x".repeat(40), githubAdmin, {
      admin: true,
      codex: true,
      root: "/operator/r/123",
    })!;
  const view = dashboard(q, "x".repeat(40), githubAdmin)!;
  assert.match(view, /Read-only/);
  assert.doesNotMatch(view, /name="token"|\/codex"|\/checks"|sensitive fixture/);
  const page = admin();
  for (const section of ["overview", "inbox", "configuration", "usage", "jobs"]) {
    assert.ok(page.includes('id="' + section + '"'), section);
  }
  assert.match(page, /Search jobs/);
  assert.match(page, /href="\/operator\/r\/123\/checks"/);
  assert.match(page, /href="\/operator\/r\/123\/codex#proxies"/);
  assert.match(page, /value="cancel"/);
  assert.match(page, /value="pause"/);
  q.db.prepare("UPDATE work SET status='failed',attempt=? WHERE id=?").run(q.p.maxAttempts, id);
  assert.doesNotMatch(admin(), /value="retry"/);
  q.db.prepare("UPDATE work SET attempt=1 WHERE id=?").run(id);
  assert.match(admin(), /value="retry"/);
  q.db.prepare("UPDATE work SET revision='old' WHERE id=?").run(id);
  assert.match(admin(), /Previous policy/);
  assert.doesNotMatch(admin(), /value="retry"|value="cancel"/);
  q.stop();
  assert.doesNotMatch(admin(), /value="pause"/);
  assert.match(admin(), /Resume/);
});

test("the overview distinguishes a disabled policy from an operator pause", (t) => {
  const page = dashboard(fixture(t, false), "x".repeat(40), githubAdmin, { admin: true });
  assert.ok(page);
  assert.match(page, /This policy is disabled/);
  assert.doesNotMatch(page, /admin resume|value="pause"/);
});

test("a new gateway guides setup without equating model configuration with access", (t) => {
  const q = fixture(t);
  const page = () => dashboard(q, "x".repeat(40), githubAdmin, { admin: true, codex: true }) ?? "";
  assert.match(page(), /Gateway checklist/);
  assert.match(page(), /Policy loaded/);
  assert.match(page(), /Test connection/);
  assert.doesNotMatch(page(), /Test passed/);
  q.enqueue("triage", { number: 1 }, "first");
  assert.doesNotMatch(page(), /Gateway checklist/);
});

test("usage shows reservations once and breaks out cost only when a call price is set", (t) => {
  const q = fixture(t);
  q.reservePanelTest();
  const page = (price?: number) => dashboard(q, "x".repeat(40), githubAdmin, { price }) ?? "";
  assert.doesNotMatch(page(), /<meter|Daily cost estimates/);
  assert.match(page(12500), /Daily cost estimates/);
  assert.match(page(12500), /0\.012500/);
});

test("a misdirected sign-in request cannot reveal the dashboard host", async (t) => {
  const login = githubLogin(undefined, "https://console.example", "Iv.fixture", "s".repeat(40));
  const server = createServer((req, res) => login.authorize(req, res));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    server.close();
  });
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const response = await fetch("http://127.0.0.1:" + address.port + "/operator");
  assert.equal(response.status, 403);
  assert.doesNotMatch(await response.text(), /console\.example|Sign in with GitHub/);
});

test("job activity is local, stage specific and only shown while running", (t) => {
  const q = fixture(t);
  const id = q.enqueue("draft", { number: 8 }, "motion");
  const page = () => dashboard(q, "x".repeat(40), githubAdmin) ?? "";
  assert.doesNotMatch(page(), /data-activity=/);
  const job = q.claim();
  assert.ok(job);
  assert.equal(job.id, id);
  for (const [stage, scene] of [
    ["baseline", "check"],
    ["generating", "build"],
    ["verifying", "check"],
    ["reviewing", "branch"],
    ["revising", "build"],
    ["publishing", "deliver"],
  ] as const) {
    q.progress(job, stage);
    const html = page();
    assert.match(html, new RegExp('data-activity="' + scene + '"'));
    assert.match(html, /prefers-reduced-motion/);
    assert.doesNotMatch(html, /src="https?:/);
  }
  q.db.prepare("UPDATE work SET status='failed' WHERE id=?").run(id);
  assert.doesNotMatch(page(), /data-activity=/);
});
