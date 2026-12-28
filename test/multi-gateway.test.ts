import assert from "node:assert/strict";
import { createHash, createHmac } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { wakeQueue } from "../src/automation/gateway-resources.ts";
import { multiGateway } from "../src/automation/multi-gateway.ts";

test("one listener isolates repo dashboards, queues, removals and installation suspension", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "hexy-multi-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const secret = "h".repeat(36);
  const env: NodeJS.ProcessEnv = {
    HEXYBOT_APP_ID: "22",
    HEXYBOT_PRIVATE_KEY: "fake",
    HEXYBOT_WEBHOOK_SECRET: secret,
    HEXYBOT_GITHUB_CLIENT_ID: "Iv.example",
    HEXYBOT_GITHUB_CLIENT_SECRET: "g".repeat(40),
    CMD_API_KEY: "ambient",
  };
  for (const [index, key] of ["one", "two", "three"].entries()) {
    writeFileSync(
      join(dir, `${key}.json`),
      JSON.stringify({
        enabled: true,
        mode: "triage",
        repo: `org/${key}`,
        repoId: index + 1,
        installation: index === 2 ? 9 : 8,
        owners: [22],
        maxCalls: 2,
      }),
    );
    const prefix = `HEXYBOT_REPO_${key.toUpperCase()}__`;
    env[`${prefix}HEXYBOT_STATE_SECRET`] = key.repeat(36);
    env[`${prefix}HEXYBOT_DASHBOARD_ORIGIN`] = `https://${key}.example`;
    env[`${prefix}CMD_API_KEY`] = `fake-${key}`;
  }
  assert.throws(() => multiGateway(dir, dir, { ...env, HEXYBOT_REPO_TWO__CMD_API_KEY: undefined }));
  assert.throws(() =>
    multiGateway(dir, dir, {
      ...env,
      HEXYBOT_REPO_TWO__HEXYBOT_DASHBOARD_ORIGIN: "https://one.example",
    }),
  );
  assert.throws(() => multiGateway(dir, dir, env), /one GitHub organization/);
  let granted = true;
  let grantChecks = 0;
  const group = multiGateway(dir, dir, env, fetch, (installation, repoId) => {
    grantChecks++;
    return granted && installation === 8 && repoId <= 2;
  });

  t.after(() => group.close());
  await new Promise<void>((resolve) => group.server.listen(0, "127.0.0.1", resolve));
  const address = group.server.address();
  assert.ok(address && typeof address === "object");
  const port = address.port;
  const get = (host: string, path = "/operator/login", method = "GET") =>
    new Promise<string>((resolve, reject) => {
      request({ host: "127.0.0.1", port, headers: { host }, path, method }, (res) => {
        res.resume();
        resolve(res.headers.location ?? String(res.statusCode));
      })
        .on("error", reject)
        .end();
    });
  assert.equal(await get("unknown.example"), "404");
  for (const name of ["one", "two"]) {
    const host = `${name}.example`;
    assert.equal(
      new URL(await get(host)).searchParams.get("redirect_uri"),
      `https://${host}/operator/callback`,
    );
  }
  const priorChecks = grantChecks;
  assert.equal(await get("one.example", "/unrecognized"), "404");
  assert.equal(await get("one.example", "/operator/login", "PUT"), "404");
  assert.equal(await get("one.example", "/operator/unknown"), "404");
  assert.equal(grantChecks, priorChecks);
  granted = false;
  assert.equal(await get("one.example"), "404");
  granted = true;
  async function send(event: string, payload: unknown, sign = secret) {
    const body = JSON.stringify(payload);
    return (
      await fetch(`http://127.0.0.1:${port}/github`, {
        method: "POST",
        headers: {
          "x-github-event": event,
          "x-hub-signature-256": `sha256=${createHmac("sha256", sign).update(body).digest("hex")}`,
        },
        body,
      })
    ).status;
  }
  const stopped = () =>
    group.queues.toSorted((a, b) => a.p.repoId - b.p.repoId).map((q) => q.stopped());
  assert.equal(
    await send("issues", { action: "closed", installation: { id: 9 }, repository: { id: 3 } }),
    204,
  );
  const policyPath = join(dir, "two.json");
  const previousPolicy = readFileSync(policyPath, "utf8");
  writeFileSync(policyPath, JSON.stringify({ ...JSON.parse(previousPolicy), maxCalls: 3 }));
  assert.equal(
    await send("installation_target", {
      action: "renamed",
      installation: { id: 8 },
      account: { id: 45 },
    }),
    202,
  );
  assert.deepEqual(stopped(), [true, false, false]);
  writeFileSync(policyPath, previousPolicy);
  for (const q of group.queues) q.start();
  assert.equal(
    await send("repository", {
      action: "renamed",
      installation: { id: 8 },
      repository: { id: 1, full_name: "org/new" },
    }),
    202,
  );
  assert.deepEqual(stopped(), [true, false, false]);
  for (const q of group.queues) q.start();
  const removal = { installation: { id: 8 }, repositories_removed: [{ id: 1 }] };
  assert.equal(await send("installation_repositories", removal, "invalid"), 400);
  assert.deepEqual(stopped(), [false, false, false]);
  assert.equal(await send("installation_repositories", removal), 202);
  assert.deepEqual(stopped(), [true, false, false]);
  assert.equal(await send("installation", { installation: { id: 8 }, action: "suspend" }), 202);
  assert.deepEqual(stopped(), [true, true, false]);
  assert.equal(
    await send("issues", { action: "closed", installation: { id: 9 }, repository: { id: 2 } }),
    204,
  );
});

function policies(dir: string, env: NodeJS.ProcessEnv, count: number) {
  for (let i = 1; i <= count; i++) {
    writeFileSync(
      join(dir, `r${i}.json`),
      JSON.stringify({
        enabled: true,
        mode: "triage",
        repo: `org/r${i}`,
        repoId: i,
        installation: 8,
        owners: [22],
        maxCalls: 2,
      }),
    );
    env[`HEXYBOT_REPO_R${i}__HEXYBOT_STATE_SECRET`] = "s".repeat(36);
    env[`HEXYBOT_REPO_R${i}__CMD_API_KEY`] = "fake";
  }
}

test("over 100 repositories share a bounded idle database cache", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "hexy-scale-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const env: NodeJS.ProcessEnv = {
    HEXYBOT_APP_ID: "22",
    HEXYBOT_PRIVATE_KEY: "fake",
    HEXYBOT_WEBHOOK_SECRET: "h".repeat(36),
    HEXYBOT_MAX_OPEN_DATABASES: "2",
    HEXYBOT_IDLE_MINUTES: "1",
  };
  policies(dir, env, 101);
  assert.throws(() => multiGateway(dir, dir, { ...env, HEXYBOT_GLOBAL_WORKERS: "0" }));
  assert.throws(() => multiGateway(dir, dir, { ...env, HEXYBOT_MAX_OPEN_DATABASES: "1.5" }));
  const group = multiGateway(dir, dir, env);
  t.after(() => group.close());
  assert.equal(group.queues.length, 101);
  const [first, second, third] = group.queues;
  assert.ok(first && second && third);
  const db = first.db;
  second.stopped();
  third.stopped();
  assert.equal(db.isOpen, false);
  assert.equal(first.stopped(), false);
  assert.equal(group.pool.size, 2);
  group.pool.evict(Date.now() + 61000);
  assert.equal(group.pool.size, 0);
  assert.equal(first.stopped(), false);
});

test("shared dashboard scopes links and forms to a repository and filters non-admins", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "hexy-switch-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const origin = "https://admin.example";
  const env: NodeJS.ProcessEnv = {
    HEXYBOT_APP_ID: "22",
    HEXYBOT_PRIVATE_KEY: "fake",
    HEXYBOT_WEBHOOK_SECRET: "h".repeat(36),
    HEXYBOT_MAX_OPEN_DATABASES: "1",
    HEXYBOT_DASHBOARD_ORIGIN: origin,
    HEXYBOT_DASHBOARD_ADMIN: "true",
    HEXYBOT_GITHUB_CLIENT_ID: "Iv.example",
    HEXYBOT_GITHUB_CLIENT_SECRET: "g".repeat(40),
  };
  policies(dir, env, 3);
  let access = true;
  const group = multiGateway(dir, dir, env, async (input) => {
    const url = new URL(String(input));
    if (url.hostname === "github.com")
      return Response.json({ access_token: "synthetic", token_type: "bearer" });
    if (url.pathname === "/user/installations")
      return Response.json({ installations: [{ id: 8 }] });
    if (url.pathname === "/repos/org/r1")
      return Response.json({ id: 1, full_name: "org/r1", owner: { id: 7 } });
    if (url.pathname.startsWith("/repos/org/r1/")) return new Response(null, { status: 403 });
    assert.equal(url.pathname, "/user/installations/8/repositories");
    return Response.json({
      repositories: [1, 2, 3, 4].map((id) => ({
        id,
        full_name: `org/r${id}`,
        permissions: { admin: access && id !== 3 },
      })),
    });
  });
  t.after(() => group.close());
  await new Promise<void>((resolve) => group.server.listen(0, "127.0.0.1", resolve));
  const addr = group.server.address();
  assert.ok(addr && typeof addr === "object");
  const port = addr.port;
  let cookie = "";
  function visit(path: string, body?: string) {
    return new Promise<{
      status?: number;
      location?: string;
      html: string;
      csp?: string;
      referrer?: string;
    }>((resolve, reject) => {
      request(
        {
          host: "127.0.0.1",
          port,
          path,
          method: body ? "POST" : "GET",
          headers: {
            host: "admin.example",
            cookie,
            origin,
            "content-type": "application/x-www-form-urlencoded",
          },
        },
        (res) => {
          cookie = res.headers["set-cookie"]?.[0]?.split(";")[0] ?? cookie;
          let html = "";
          res.on("data", (chunk) => {
            html += chunk;
          });
          res.on("end", () =>
            resolve({
              status: res.statusCode,
              location: res.headers.location,
              html,
              csp: String(res.headers["content-security-policy"]),
              referrer: String(res.headers["referrer-policy"]),
            }),
          );
        },
      )
        .on("error", reject)
        .end(body);
    });
  }
  const home = await visit("/");
  assert.equal(home.status, 200);
  assert.match(home.html, /Sign in with GitHub/);
  assert.match(home.html, /Self-hosted/);
  assert.match(home.html, /admin\.example/);
  const signedOut = await visit("/operator");
  assert.equal(signedOut.html, home.html);
  assert.doesNotMatch(signedOut.html, /org\/r1|<script|name="token"/);
  const denied = await visit("/operator/callback?state=forged&code=secret-value");
  assert.equal(denied.status, 403);
  assert.match(denied.html, /Sign in with GitHub/);
  assert.doesNotMatch(denied.html, /secret-value|forged|org\/r1/);
  assert.doesNotMatch(home.html, /org\/r1|private details/);
  for (const path of ["/healthz", "/healthz?check=1"]) {
    const health = await visit(path);
    assert.equal(health.status, 200);
    assert.equal(health.html, "ok\n");
  }
  assert.equal((await visit("/?source=guide")).status, 200);
  assert.equal((await visit("/", "ignored")).status, 404);
  const start = await visit("/operator/login");
  assert.ok(start.location);
  const state = new URL(start.location).searchParams.get("state");
  assert.equal((await visit(`/operator/callback?state=${state}&code=mock`)).location, "/operator");
  for (const q of group.queues) {
    const number = 900 + q.p.repoId;
    q.enqueue("triage", { number }, "pending");
    const job = q.claim();
    assert.ok(job);
    q.finish(job, "waiting", { number, recommendation: "clarify", message: "private details" });
  }
  const index = await visit("/operator");
  assert.match(index.html, /Owner inbox/);
  assert.match(index.html, /Search repositories/);
  assert.equal((await visit("/")).location, "/operator");
  assert.match(index.html, /org\/r1\/issues\/901/);
  assert.match(index.html, /org\/r2\/issues\/902/);
  assert.doesNotMatch(index.html, /issues\/903|private details|[a-f0-9]{32}\.[a-f0-9]{32}/);
  assert.match(index.html, /org\/r1/);
  assert.match(index.html, /org\/r2/);
  assert.doesNotMatch(index.html, /org\/r3/);
  assert.doesNotMatch(index.html, /org\/r4/);
  const discovery = await visit("/operator?discover=1");
  assert.equal(discovery.referrer, "same-origin");
  assert.match(discovery.html, /org\/r4/);
  assert.doesNotMatch(discovery.html, /org\/r3/);
  assert.equal((await visit("/operator/r/4")).status, 404);
  const report = await visit("/operator/r/1/checks");
  assert.match(report.html, /Actions checks · org\/r1/);
  assert.match(report.html, /Unverified/);
  assert.match(report.html, /action="\/operator\/logout"/);
  assert.doesNotMatch(report.html, /synthetic/);
  const one = "/operator/r/1",
    two = "/operator/r/2";
  const first = await visit(one);
  for (const page of [index, first]) {
    const code = page.html.match(/<script\s*>(.*?)<\/script\s*>/is)?.[1];
    assert.ok(code);
    assert.ok(
      page.csp?.includes(
        "script-src 'sha256-" + createHash("sha256").update(code).digest("base64") + "'",
      ),
    );
    assert.ok(page.csp?.includes("form-action 'self'"));
  }
  assert.match(first.html, /Answer a question/);
  assert.match(first.html, /issues\/901/);
  assert.doesNotMatch(first.html, /issues\/902|private details/);
  assert.ok(first.html.includes(`href="${one}/codex"`));
  assert.ok(first.html.includes(`action="${one}"`));
  const token = first.html.match(/name="token" value="([a-f0-9]+)"/)?.[1];
  assert.ok(token);
  assert.match((await visit(two)).html, /org\/r2/);
  const models = await visit(`${one}/codex`);
  assert.equal(models.status, 200);
  assert.ok(models.html.includes(`href="${one}/codex#proxies" data-panel="proxies"`));
  assert.match(models.html, /action="\/operator\/logout"/);
  assert.ok(models.html.includes(`href="${one}"`));
  const form = `action=pause&token=${token}&id=`;
  assert.equal((await visit(two, form)).status, 403);
  assert.equal((await visit(one, form)).location, one);
  assert.deepEqual(
    group.queues.map((q) => q.stopped()),
    [true, false, false],
  );
  assert.match((await visit("/operator")).html, /Paused/);
  access = false;
  assert.equal((await visit(two)).status, 403);
  assert.match((await visit("/operator")).html, /Sign in with GitHub/);
  const again = await visit("/operator/login");
  const next = new URL(again.location!).searchParams.get("state");
  await visit("/operator/callback?state=" + next + "&code=mock");
  assert.equal((await visit("/operator/logout", "logout=1")).location, "/operator");
  assert.equal((await visit("/operator")).html, home.html);
});

test("cold queues see CLI changes and wake for deferred jobs without reopening on each poll", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "hexy-wake-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const env: NodeJS.ProcessEnv = {
    HEXYBOT_APP_ID: "22",
    HEXYBOT_PRIVATE_KEY: "fake",
    HEXYBOT_WEBHOOK_SECRET: "h".repeat(36),
  };
  policies(dir, env, 1);
  const group = multiGateway(dir, dir, env);
  t.after(() => group.close());
  const [q] = group.queues;
  assert.ok(q);
  const file = join(dir, "8-1.sqlite");
  group.pool.evict(Infinity);
  const due = wakeQueue(q, file);
  group.pool.evict(Infinity);
  assert.equal(due(), false);
  assert.equal(group.pool.size, 0);
  assert.equal(due("plans"), false);
  assert.equal(due("linked"), false);
  q.db.prepare("INSERT INTO plans VALUES(?,?,?,?)").run(q.p.tenant, q.p.revision, 7, '{"issue":7}');
  assert.equal(due("plans"), true);
  assert.equal(due(), false);
  const later = Date.now() + 60000;
  q.db.prepare("INSERT INTO polling VALUES(?,?,?,?,0,1)").run(q.p.tenant, q.p.revision, 7, later);
  assert.equal(due("plans"), false);
  q.db
    .prepare("INSERT INTO work VALUES(?,?,?,?,'{}','queued',0,'',?,0)")
    .run(q.p.tenant, "pending", "triage", q.p.revision, later);
  assert.equal(due(), false);
  assert.equal(due("linked"), true);
  t.mock.timers.enable({ apis: ["Date"], now: later + 1 });
  assert.equal(due(), true);
  assert.equal(due("plans"), true);
  q.stop();
  assert.equal(due(), false);
});

test("self-hosted gateway rejects a second owner even with the same installation", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "hexy-owner-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const env: NodeJS.ProcessEnv = {
    HEXYBOT_APP_ID: "22",
    HEXYBOT_PRIVATE_KEY: "fake",
    HEXYBOT_WEBHOOK_SECRET: "h".repeat(36),
  };
  policies(dir, env, 2);
  const path = join(dir, "r2.json");
  writeFileSync(path, readFileSync(path, "utf8").replace("org/r2", "another/r2"));
  assert.throws(() => multiGateway(dir, dir, env), /one GitHub organization/);
});

test("MCP status reads only the bearer grant's current, active repository", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "hexy-mcp-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const token = "a".repeat(64);
  const hash = createHash("sha256").update(token).digest("hex");
  const expired = "b".repeat(64);
  const expiredHash = createHash("sha256").update(expired).digest("hex");
  const grant = { installation: 8, repoId: 1, expires: Date.now() + 60000 };
  const env: NodeJS.ProcessEnv = {
    HEXYBOT_APP_ID: "22",
    HEXYBOT_PRIVATE_KEY: "fake",
    HEXYBOT_WEBHOOK_SECRET: "h".repeat(36),
    HEXYBOT_MCP_GRANTS: JSON.stringify({ [hash]: grant, [expiredHash]: { ...grant, expires: 1 } }),
  };
  policies(dir, env, 2);
  assert.throws(
    () => multiGateway(dir, dir, { ...env, HEXYBOT_MCP_GRANTS: "{" }),
    /Invalid HEXYBOT_MCP_GRANTS/,
  );
  let admitted = true,
    remaining = Infinity;
  const group = multiGateway(
    dir,
    dir,
    env,
    fetch,
    (installation, repoId) => --remaining >= 0 && admitted && installation === 8 && repoId === 1,
  );
  t.after(() => group.close());
  const [one, two] = group.queues;
  assert.ok(one && two);
  one.enqueue("draft", { number: 12, instruction: "private", stage: "verifying" }, "first");
  one.enqueue("question", { number: 13, stage: "private" }, "second");
  one.enqueue("comment", { number: 14 }, "third");
  two.enqueue("draft", { number: 15 }, "other");
  const stale = one.enqueue("triage", { number: 16 }, "stale");
  one.db.prepare("UPDATE work SET revision='old' WHERE id=?").run(stale);
  await new Promise<void>((resolve) => group.server.listen(0, "127.0.0.1", resolve));
  const address = group.server.address();
  assert.ok(address && typeof address === "object");
  const url = "http://127.0.0.1:" + address.port + "/mcp";
  const send = (method: string, params = {}, headers = {}, id: number | null = 1) =>
    fetch(url, {
      method: "POST",
      headers: {
        Authorization: "Bearer " + token,
        Accept: "application/json, text/event-stream",
        "Content-Type": "application/json",
        "MCP-Protocol-Version": "2025-11-25",
        ...headers,
      },
      body: JSON.stringify({ jsonrpc: "2.0", method, params, id: id ?? undefined }),
    });
  const jobs = { name: "hexybot_list_jobs" };
  assert.equal((await send("tools/list", {}, { Authorization: "" })).status, 401);
  assert.equal((await send("tools/list", {}, { Origin: "https://other.example" })).status, 403);
  assert.equal((await send("tools/list", {}, { "MCP-Protocol-Version": "invalid" })).status, 400);
  assert.equal((await send("tools/list", {}, { Accept: "text/html" })).status, 406);
  assert.equal((await send("tools/list", { large: "x".repeat(17000) })).status, 413);
  const init = await send("initialize", {
    protocolVersion: "2025-11-25",
    capabilities: {},
    clientInfo: { name: "fixture", version: "1" },
  });
  assert.equal(init.headers.get("MCP-Protocol-Version"), "2025-11-25");
  assert.deepEqual((await init.json()).result.capabilities, { tools: {} });
  assert.equal((await send("notifications/initialized", {}, {}, null)).status, 202);
  assert.equal((await send("ping", {}, {}, 0).then((r) => r.json())).id, 0);
  const list = (await (await send("tools/list")).json()).result.tools;
  assert.deepEqual(
    list.map((x: { name: string }) => x.name),
    ["hexybot_repository_status", jobs.name],
  );
  const call = async (params: object) => (await send("tools/call", params)).json();
  assert.equal((await call({ name: "approve" })).error.code, -32602);
  assert.equal((await call({ ...jobs, arguments: { repoId: 2 } })).error.code, -32602);
  const status = (await call({ name: "hexybot_repository_status" })).result.structuredContent;
  assert.deepEqual(status, { repository: "org/r1", repoId: 1, installation: 8, gateway: "active" });
  const result = (await call(jobs)).result;
  assert.deepEqual(JSON.parse(result.content[0].text), result.structuredContent);
  assert.doesNotMatch(JSON.stringify(result), /private/);
  assert.deepEqual(
    result.structuredContent.jobs.map((j: { number: number }) => j.number).sort(),
    [12, 13],
  );
  const single = (await call({ ...jobs, arguments: { number: 12 } })).result.structuredContent;
  assert.equal(single.jobs.length, 1);
  assert.equal(single.jobs[0].stage, "verifying");
  for (let i = 20; i < 72; i++) one.enqueue("triage", { number: i }, String(i));
  const page = (await call(jobs)).result.structuredContent;
  assert.equal(page.jobs.length, 50);
  assert.equal(page.partial, true);
  const policyPath = join(dir, "r1.json");
  const saved = readFileSync(policyPath, "utf8");
  writeFileSync(policyPath, JSON.stringify({ ...JSON.parse(saved), maxCalls: 9 }));
  assert.equal((await send("tools/call", jobs)).status, 403);
  writeFileSync(policyPath, saved);
  admitted = false;
  assert.equal((await send("tools/call", jobs)).status, 403);
  admitted = true;
  assert.equal(
    (await send("tools/call", jobs, { Authorization: "Bearer " + expired })).status,
    401,
  );
  remaining = 1;
  assert.equal((await call(jobs)).result.isError, true);
  remaining = Infinity;
  for (let i = 0; i < 120; i++) await (await send("ping", {}, { Authorization: "" })).arrayBuffer();
  assert.equal((await send("ping", {}, { Authorization: "" })).status, 429);
  assert.equal((await send("ping")).status, 200);
  one.stop();
  assert.equal((await send("tools/call", jobs)).status, 403);
});

test("multi-gateway control endpoint enforces grants and supports status, hold, resume, retry, cancel", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "hexy-control-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const secret = "h".repeat(36);
  const token = "c".repeat(64);
  const token2 = "e".repeat(64);
  const expired = "d".repeat(64);
  const env: NodeJS.ProcessEnv = {
    HEXYBOT_APP_ID: "22",
    HEXYBOT_PRIVATE_KEY: "fake",
    HEXYBOT_WEBHOOK_SECRET: secret,
    HEXYBOT_CONTROL_GRANTS: JSON.stringify({
      [createHash("sha256").update(token).digest("hex")]: {
        installation: 8,
        repoId: 1,
        expires: Date.now() + 60000,
      },
      [createHash("sha256").update(token2).digest("hex")]: {
        installation: 8,
        repoId: 2,
        expires: Date.now() + 60000,
      },
      [createHash("sha256").update(expired).digest("hex")]: {
        installation: 8,
        repoId: 1,
        expires: 1,
      },
    }),
  };
  policies(dir, env, 2);
  assert.throws(
    () => multiGateway(dir, dir, { ...env, HEXYBOT_CONTROL_GRANTS: "{" }),
    /Invalid HEXYBOT_CONTROL_GRANTS/,
  );

  let admitted = true;
  const group = multiGateway(
    dir,
    dir,
    env,
    fetch,
    (installation, repoId) => admitted && installation === 8 && (repoId === 1 || repoId === 2),
  );
  t.after(() => group.close());
  const [one, two] = group.queues;
  assert.ok(one && two);
  const draftId = one.enqueue(
    "draft",
    { number: 42, instruction: "secret-fix-instruction", stage: "verifying" },
    "draft-1",
  );
  const failedId = one.enqueue("draft", { number: 43, stage: "generating" }, "draft-2");
  one.db.prepare("UPDATE work SET status='failed', attempt=1 WHERE id=?").run(failedId);
  const triageId = one.enqueue("triage", { number: 44 }, "triage-1");
  const repo2JobId = two.enqueue("triage", { number: 99 }, "repo2-triage-1");
  assert.ok(draftId && failedId && triageId && repo2JobId);

  await new Promise<void>((resolve) => group.server.listen(0, "127.0.0.1", resolve));
  const address = group.server.address();
  assert.ok(address && typeof address === "object");
  const url = "http://127.0.0.1:" + address.port + "/control";
  const post = (body: unknown, headers: Record<string, string> = {}) =>
    fetch(url, {
      method: "POST",
      headers: {
        Authorization: "Bearer " + token,
        "Content-Type": "application/json",
        ...headers,
      },
      body: JSON.stringify(body),
    });

  assert.equal(
    (await fetch(url, { method: "GET", headers: { Authorization: "Bearer " + token } })).status,
    405,
  );
  assert.equal((await post({ action: "status" }, { Authorization: "" })).status, 401);
  assert.equal(
    (await post({ action: "status" }, { Authorization: "Bearer " + expired })).status,
    401,
  );
  assert.equal((await post({ action: "status" }, { Origin: "https://evil.example" })).status, 403);
  assert.equal((await post({ action: "unknown" })).status, 400);
  assert.equal((await post({ action: "cancel", id: "not-a-hash" })).status, 400);
  assert.equal((await post({ action: "status", number: 0 })).status, 400);
  assert.equal((await post({ action: "status", pad: "x".repeat(20000) })).status, 413);

  // Cross-repo tenant isolation: token2 only sees org/r2 and cannot control org/r1 jobs
  const repo2StatusRes = await post({ action: "status" }, { Authorization: "Bearer " + token2 });
  assert.equal(repo2StatusRes.status, 200);
  const repo2StatusJson = await repo2StatusRes.json();
  assert.equal(repo2StatusJson.repository, "org/r2");
  assert.equal(repo2StatusJson.jobs.length, 1);
  assert.equal(repo2StatusJson.jobs[0].id, repo2JobId);
  assert.equal(
    (await post({ action: "cancel", id: triageId }, { Authorization: "Bearer " + token2 })).status,
    404,
  );

  const statusRes = await post({ action: "status" });
  assert.equal(statusRes.status, 200);
  const statusJson = await statusRes.json();
  assert.equal(statusJson.repository, "org/r1");
  assert.equal(statusJson.gateway, "active");
  assert.doesNotMatch(JSON.stringify(statusJson), /secret-fix-instruction/);
  assert.equal(statusJson.jobs.length, 3);

  const filteredRes = await post({ action: "status", number: 42 });
  assert.equal(filteredRes.status, 200);
  const filteredJson = await filteredRes.json();
  assert.equal(filteredJson.jobs.length, 1);
  assert.equal(filteredJson.jobs[0].id, draftId);
  assert.deepEqual(filteredJson.jobs[0].controls, ["hold", "cancel"]);

  // Wrong number mismatch -> 404
  assert.equal((await post({ action: "hold", id: draftId, number: 99 })).status, 404);

  // Hold -> Resume
  const holdRes = await post({ action: "hold", id: draftId, number: 42 });
  assert.equal(holdRes.status, 200);
  assert.equal((await holdRes.json()).status, "held");
  // Holding again -> 409
  assert.equal((await post({ action: "hold", id: draftId })).status, 409);

  const resumeRes = await post({ action: "resume", id: draftId, number: 42 });
  assert.equal(resumeRes.status, 200);
  assert.equal((await resumeRes.json()).status, "queued");

  // Retry failed draft
  const retryRes = await post({ action: "retry", id: failedId, number: 43 });
  assert.equal(retryRes.status, 200);
  assert.equal((await retryRes.json()).status, "queued");

  // Cancel triage job
  const cancelRes = await post({ action: "cancel", id: triageId, number: 44 });
  assert.equal(cancelRes.status, 200);
  assert.equal((await cancelRes.json()).status, "cancelled");

  // Admission revoked -> 403
  admitted = false;
  assert.equal((await post({ action: "status" })).status, 403);
  admitted = true;

  // Queue stopped -> 403
  one.stop();
  assert.equal((await post({ action: "status" })).status, 403);
});
