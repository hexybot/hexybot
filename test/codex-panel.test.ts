import assert from "node:assert/strict";
import { createServer } from "node:http";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { codexPanel } from "../src/automation/codex-panel.ts";
import { proxyPanel } from "../src/automation/proxy-panel.ts";

test("Codex panel scopes sign-in to an authenticated browser and gates synthetic tests", async (t) => {
  const password = "z".repeat(36);
  const authorization = `Basic ${Buffer.from(`operator:${password}`).toString("base64")}`;
  let connected = false,
    tests = 0;
  let received = false;
  let finish!: () => void;
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  const env: NodeJS.ProcessEnv = {
    HEXYBOT_STATE_SECRET: password,
    HEXYBOT_DASHBOARD_PROXIES: "true",
    HEXYBOT_OPENAI_HTTP_PROXY: "http://locked.invalid",
  };
  const scope = { db, tenant: "1/2", repo: "test/demo" };
  const providers = ["pi/deepseek", "openai", "acp/fast"];
  const panel = codexPanel(
    password,
    [
      {
        name: "work",
        model: "mock",
        async status() {
          return connected ? "connected" : "missing";
        },
        async connect(show, signal) {
          show("AAAA-BBBBB");
          await new Promise<void>((resolve, reject) => {
            finish = resolve;
            signal.addEventListener("abort", () => reject(Error("sensitive")));
          });
          connected = true;
        },
        async disconnect() {
          connected = false;
        },
        async test() {
          tests++;
        },
      },
      {
        name: "browser",
        kind: "oauth/openai",
        model: "mock",
        async status() {
          return "missing";
        },
        async connect(show, signal, manualCurrent, manual) {
          show("", "https://auth.openai.com/api/accounts/authorize?state=sample");
          received = (await manual(signal)) === "synthetic-return" && manualCurrent();
        },
        async test() {},
        async disconnect() {},
      },
    ],
    () => true,
    false,
    proxyPanel(providers, env, scope),
  );
  const server = createServer(panel.handle);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    panel.close();
    server.close();
  });
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const origin = `http://127.0.0.1:${address.port}`;
  const url = `${origin}/operator/codex`;
  assert.equal((await fetch(url)).status, 401);
  const page = await fetch(url, { headers: { authorization } });
  assert.equal(page.headers.get("referrer-policy"), "same-origin");
  const cookie = page.headers.get("set-cookie")?.split(";")[0];
  assert.ok(cookie);
  const html = await page.text();
  const token = html.match(/name="token" value="([a-f0-9]+)"/)?.[1];
  assert.ok(token);
  const get = async () => (await fetch(url, { headers: { authorization, cookie } })).text();
  const post = (
    action: string,
    from = origin,
    name = "work",
    fields: Record<string, string> = {},
  ) =>
    fetch(url, {
      method: "POST",
      headers: { authorization, origin: from, cookie },
      body: new URLSearchParams({ action, token, name, ...fields }),
      redirect: "manual",
    });
  assert.match(html, /test\/demo\/settings\/secrets\/actions/);
  assert.match(html, /secrets.HEXYBOT_PI_DEEPSEEK_HTTPS_PROXY/);
  assert.doesNotMatch(html, /locked.invalid/);
  const fields = { HTTPS_PROXY: "http://user:fakepassword@proxy.invalid", NO_PROXY: "localhost" };
  for (const target of ["openai", "unknown"])
    assert.equal((await post("save-proxy", origin, target, fields)).status, 403);
  assert.equal((await post("save-proxy", "https://evil.invalid", "acp/fast", fields)).status, 403);
  assert.equal((await post("save-proxy", origin, "acp/fast", fields)).status, 303);
  assert.equal(env.HEXYBOT_ACP_FAST_HTTPS_PROXY, fields.HTTPS_PROXY);
  assert.equal(
    (await post("save-proxy", origin, "acp/fast", { HTTP_PROXY: "file:///tmp" })).status,
    403,
  );
  assert.doesNotMatch(await get(), /fakepassword|proxy.invalid/);
  const fresh = {
    HEXYBOT_STATE_SECRET: password,
    HEXYBOT_DASHBOARD_PROXIES: "true",
  } as NodeJS.ProcessEnv;
  proxyPanel(providers, fresh, { ...scope, tenant: "2/2" });
  assert.equal(fresh.HEXYBOT_ACP_FAST_HTTPS_PROXY, undefined);
  proxyPanel(providers, fresh, scope);
  assert.equal(fresh.HEXYBOT_ACP_FAST_HTTPS_PROXY, fields.HTTPS_PROXY);
  assert.equal((await post("clear-proxy", origin, "acp/fast")).status, 303);
  assert.equal(env.HEXYBOT_ACP_FAST_HTTPS_PROXY, undefined);
  assert.equal((await post("connect", "https://example.invalid")).status, 403);
  assert.equal((await post("connect", "null")).status, 403);
  const stale = await post("connect", origin, "work", { token: "expired" });
  assert.equal(stale.status, 403);
  assert.match(await stale.text(), /href="\/operator\/codex"/);
  assert.equal((await post("connect", origin, "unknown")).status, 403);
  assert.equal((await post("connect")).status, 303);
  const pending = await get();
  assert.match(pending, /AAAA-BBBBB/);
  assert.match(pending, /Copy code and open/);
  assert.match(pending, /navigator.clipboard.writeText/);
  assert.match(pending, /href="https:\/\/auth.openai.com\/codex\/device"/);
  assert.doesNotMatch(pending, /href="[^"]*AAAA-BBBBB/);
  assert.doesNotMatch(
    await (await fetch(url, { headers: { authorization } })).text(),
    /AAAA-BBBBB/,
  );
  assert.equal((await post("connect")).status, 403);
  finish();
  await new Promise((resolve) => setImmediate(resolve));
  assert.doesNotMatch(await get(), /AAAA-BBBBB/);
  assert.equal((await post("connect", origin, "browser")).status, 303);
  assert.match(await get(), /Finish sign-in/);
  assert.doesNotMatch(
    await (await fetch(url, { headers: { authorization } })).text(),
    /state=sample/,
  );
  assert.equal(
    (await post("callback", origin, "browser", { callback: "synthetic-return" })).status,
    303,
  );
  assert.equal(received, true);
  assert.doesNotMatch(await get(), /synthetic-return|state=sample/);
  assert.equal(
    (await post("callback", origin, "browser", { callback: "synthetic-return" })).status,
    403,
  );
  assert.equal((await post("test", origin, "work", { model: "unapproved" })).status, 403);
  assert.equal(tests, 0);
  assert.equal((await post("test")).status, 303);
  assert.match(await get(), /Test passed/);
  assert.equal(tests, 1);
  assert.equal((await post("disconnect")).status, 303);
  assert.equal(connected, false);
  assert.equal((await post("test")).status, 403);
});

test("subscription profiles bind ordered logins to the provider and installation", async () => {
  const { gatewayModels } = await import("../src/automation/models.ts");
  const { vault } = await import("../src/codex.ts");
  const { localSubscriptions } = await import("../src/automation/codex-panel.ts");
  const entries = localSubscriptions(() => {});
  assert.deepEqual(
    entries.map((x) => x.name),
    ["codex", "github-copilot", "kimi-coding", "meta", "openai", "xai"],
  );
  for (const entry of entries) {
    const id = entry.name === "codex" ? "codex" : `oauth/${entry.name}`;
    const { base } = gatewayModels(id, entry.model, { credentials: ["first", "second"] });
    assert.ok("credentials" in base);
    assert.deepEqual(base.credentials, ["first", "second"]);
    assert.ok(entry.models?.includes(entry.model));
  }
  for (const id of ["oauth/unknown", "oauth/anthropic", "oauth/openai-codex"])
    assert.throws(() => gatewayModels(id, "model", { credentials: ["first"] }));
  const secret = "a".repeat(36);
  const a = vault("1/2", "first", secret, "oauth/meta");
  const b = vault("1/2", "first", secret, "oauth/xai");
  assert.throws(() =>
    b.decrypt(a.encrypt({ type: "oauth", access: "mock", refresh: "fake", expires: 1 })),
  );
});

test("device flows use trusted provider origins, abort without saving and isolate local logins", async (t) => {
  const { mkdtempSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { execFileSync } = await import("node:child_process");
  const home = mkdtempSync(join(tmpdir(), "hexy-synthetic-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  execFileSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `
 import assert from "node:assert/strict";
 import {deviceLogin,localLogin} from "./src/codex.ts";
 import {readdirSync} from "node:fs";
 for(const [kind,host] of [["oauth/kimi-coding","auth.kimi.com"],["oauth/github-copilot","github.com"],["oauth/meta","auth.meta.com"],["oauth/xai","auth.x.ai"],["oauth/xai","example.invalid"]]){
 const uri="https://"+host+"/login/device";
 globalThis.fetch=async()=>Response.json({device_code:"fake",user_code:"AAAA-BBBB",verification_uri:uri,verification_uri_complete:uri,interval:2,expires_in:600});
 const ctrl=new AbortController();
 let shown=false;
 await assert.rejects(deviceLogin(localLogin(kind),(code,url)=>{shown=code==="AAAA-BBBB"&&url===uri;ctrl.abort()},AbortSignal.any([ctrl.signal,AbortSignal.timeout(2000)])));
 assert.equal(shown,host!=="example.invalid",kind);
 }
 assert.deepEqual(readdirSync(process.env.HOME+"/.hexybot"),[]);
 `,
    ],
    { env: { HOME: home, PATH: process.env.PATH }, timeout: 15000 },
  );
});

test("Actions publishing binds a fresh value to the signed-in session and its origin", async (t) => {
  const panel = codexPanel("x".repeat(32), [], () => true);
  let published = 0;
  const server = createServer((req, res) =>
    panel.handle(req, res, {
      id: "synthetic",
      origin: "https://console.example",
      verify: async () => {},
      secrets: {
        html: (token) => `<input name="token" value="${token}">`,
        save: async (name, value, current, destination) => {
          assert.equal(name, "HEXYBOT_MODEL_KEY");
          assert.equal(value, "synthetic-secret");
          assert.equal(destination, "repository");
          assert.ok(current());
          published++;
          return "Saved";
        },
      },
    }),
  );
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    panel.close();
    server.close();
  });
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const url = `http://127.0.0.1:${address.port}/operator/codex`;
  const { request } = await import("node:http");
  const send = (origin: string, body?: string) =>
    new Promise<{ status: number | undefined; html: string }>((resolve, reject) => {
      const req = request(
        url,
        {
          method: body ? "POST" : "GET",
          headers: {
            Host: "console.example",
            Origin: origin,
            "Content-Type": "application/x-www-form-urlencoded",
          },
        },
        (res) => {
          let html = "";
          res.on("data", (chunk) => {
            html += chunk;
          });
          res.on("end", () => resolve({ status: res.statusCode, html }));
        },
      );
      req.on("error", reject);
      req.end(body);
    });
  const origin = "https://console.example";
  const token = (await send(origin)).html.match(/name="token" value="([a-f0-9]+)"/)?.[1];
  assert.ok(token);
  const body = new URLSearchParams({
    token,
    action: "publish-secret",
    name: "HEXYBOT_MODEL_KEY",
    value: "synthetic-secret",
    destination: "repository",
  }).toString();
  assert.equal((await send("https://other.example", body)).status, 403);
  assert.equal((await send(origin, body.replace(token, "expired"))).status, 403);
  const result = await send(origin, body);
  assert.equal(result.status, 200);
  assert.doesNotMatch(result.html, /synthetic-secret/);
  assert.equal(published, 1);
});
