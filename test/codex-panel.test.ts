import assert from "node:assert/strict";
import { createServer } from "node:http";
import test from "node:test";
import { codexPanel } from "../src/automation/codex-panel.ts";

test("Codex panel scopes sign-in to an authenticated browser and gates synthetic tests", async (t) => {
  const password = "z".repeat(36);
  const authorization = `Basic ${Buffer.from(`operator:${password}`).toString("base64")}`;
  let connected = false,
    tests = 0;
  let finish!: () => void;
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
        async test() {
          tests++;
        },
      },
    ],
    () => true,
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
  const cookie = page.headers.get("set-cookie")?.split(";")[0];
  assert.ok(cookie);
  const html = await page.text();
  const token = html.match(/name="token" value="([a-f0-9]+)"/)?.[1];
  assert.ok(token);
  const get = async () => (await fetch(url, { headers: { authorization, cookie } })).text();
  const post = (action: string, from = origin, name = "work") =>
    fetch(url, {
      method: "POST",
      headers: { authorization, origin: from, cookie },
      body: new URLSearchParams({ action, token, name }),
      redirect: "manual",
    });
  assert.equal((await post("connect", "https://example.invalid")).status, 403);
  assert.equal((await post("connect", origin, "unknown")).status, 403);
  assert.equal((await post("connect")).status, 303);
  assert.match(await get(), /AAAA-BBBBB/);
  assert.doesNotMatch(
    await (await fetch(url, { headers: { authorization } })).text(),
    /AAAA-BBBBB/,
  );
  assert.equal((await post("connect")).status, 403);
  finish();
  await new Promise((resolve) => setImmediate(resolve));
  assert.doesNotMatch(await get(), /AAAA-BBBBB/);
  assert.equal(tests, 0);
  assert.equal((await post("test")).status, 303);
  assert.match(await get(), /Test passed/);
  assert.equal(tests, 1);
});
