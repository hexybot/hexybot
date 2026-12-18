import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer, type IncomingHttpHeaders } from "node:http";
import test, { type TestContext } from "node:test";
import { providerNetwork } from "../src/proxy.ts";

async function server(t: TestContext) {
  const seen: string[] = [];
  const headers: IncomingHttpHeaders[] = [];
  const s = createServer((req, res) => {
    seen.push(req.url ?? "");
    headers.push(req.headers);
    res.end("direct");
  });
  s.on("connect", (req, socket) => {
    seen.push(req.url ?? "");
    socket.end("HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n");
  });
  s.listen(0, "127.0.0.1");
  await once(s, "listening");
  t.after(() => {
    s.closeAllConnections();
    s.close();
  });
  const addr = s.address();
  assert.ok(addr && typeof addr !== "string");
  return { seen, headers, url: `http://127.0.0.1:${addr.port}` };
}
test("Pi proxy isolation, explicit bypass and no direct retry when CONNECT fails", async (t) => {
  const proxy = await server(t),
    origin = await server(t);
  const env = {
    HEXYBOT_PI_DEEPSEEK_ALL_PROXY: proxy.url,
    HEXYBOT_OPENAI_ALL_PROXY: proxy.url,
    HEXYBOT_OPENAI_NO_PROXY: "127.0.0.1",
  };
  const request = async () => (await fetch(origin.url)).text();
  const [a, b, c] = await Promise.allSettled([
    providerNetwork("pi/deepseek", request, env),
    providerNetwork("openai", request, env),
    request(),
  ]);
  assert.equal(a.status, "rejected");
  assert.equal(b.status, "fulfilled");
  assert.equal(c.status, "fulfilled");
  assert.equal(proxy.seen.length, 1);
  assert.equal(origin.seen.length, 2);
});
test("invalid proxy config fails before dispatch and hides credentials", async () => {
  await assert.rejects(
    providerNetwork("openai", async () => assert.fail(), {
      HEXYBOT_OPENAI_HTTPS_PROXY: "bad://fake:secret@local",
    }),
    (e) => e instanceof Error && /proxy/i.test(e.message) && !e.message.includes("secret"),
  );
});

test("gateway routes OpenAI, Pi inference and balance checks through their own proxies", async (t) => {
  const { gatewayEngine } = await import("../src/automation/gateway.ts");
  const { balance } = await import("../src/automation/model-routing.ts");
  const { piCatalog } = await import("../src/pi.ts");
  const openai = await server(t),
    deepseek = await server(t);
  const env = {
    HEXYBOT_OPENAI_HTTPS_PROXY: openai.url,
    HEXYBOT_PI_DEEPSEEK_HTTPS_PROXY: deepseek.url,
    OPENAI_API_KEY: "fixture",
    HEXYBOT_PI_API_KEY: "fixture",
  };
  const signal = AbortSignal.timeout(3000);
  for (const provider of ["openai", "pi/deepseek"] as const) {
    const run = gatewayEngine(
      {
        provider,
        profile: "default",
        secret: "HEXYBOT_MODEL_KEY",
        model: provider === "openai" ? "fixture" : (piCatalog("deepseek")[0] ?? ""),
      },
      "1/1",
      env,
    );
    await assert.rejects(run("", "", signal));
  }
  await balance("fixture", signal, env);
  assert.deepEqual(openai.seen, ["api.openai.com:443"]);
  assert.deepEqual(deepseek.seen, ["api.deepseek.com:443", "api.deepseek.com:443"]);
});

test("authenticated proxy tunnels a local response and keeps proxy auth off the origin", async (t) => {
  const { connect } = await import("node:net");
  const origin = await server(t);
  const tunnel = createServer();
  let auth: string | undefined;
  tunnel.on("connect", (req, client, head) => {
    auth = req.headers["proxy-authorization"];
    const upstream = connect(Number(new URL(origin.url).port), "127.0.0.1", () => {
      client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      upstream.write(head);
      upstream.pipe(client).pipe(upstream);
    });
    client.on("error", () => upstream.destroy());
    upstream.on("error", () => client.destroy());
  });
  tunnel.listen(0, "127.0.0.1");
  await once(tunnel, "listening");
  t.after(() => {
    tunnel.close();
  });
  const addr = tunnel.address();
  assert.ok(addr && typeof addr !== "string");
  const env = { HEXYBOT_CODEX_HTTP_PROXY: `http://user:fixture@127.0.0.1:${addr.port}` };
  const result = await providerNetwork(
    "codex",
    async () => {
      await Promise.resolve();
      return (
        await fetch(origin.url, {
          headers: { connection: "close" },
          signal: AbortSignal.timeout(3000),
        })
      ).text();
    },
    env,
  );
  assert.equal(result, "direct");
  assert.equal(auth, `Basic ${Buffer.from("user:fixture").toString("base64")}`);
  assert.deepEqual(origin.seen, ["/"]);
  assert.equal(origin.headers[0]?.["proxy-authorization"], undefined);
});

test("Pi OAuth login and refresh use the subscription proxy even with SDK-owned fetch", async (t) => {
  const { execFile } = await import("node:child_process");
  const { promisify } = await import("node:util");
  const { mkdtemp, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const home = await mkdtemp(join(tmpdir(), "hexy-proxy-login-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const proxy = await server(t),
    origin = await server(t);
  await promisify(execFile)(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `
 import assert from "node:assert/strict";
 import {writeFileSync} from "node:fs";
 import {deviceLogin,codex,vault} from "./src/codex.ts";
 const scope=vault("1/2","fixture","s".repeat(40));
 const local=globalThis.fetch;
 globalThis.fetch=(url,init)=>local(process.env.FIXTURE,init);
 const signal=AbortSignal.timeout(5000);
 await assert.rejects(deviceLogin(scope,()=>{},signal));
 writeFileSync(process.env.HOME+"/.hexybot/"+scope.id+".json",scope.encrypt({type:"oauth",access:"fake",refresh:"fixture",expires:1}),{mode:0o600});
 await assert.rejects(codex("gpt-6.1-terra",[scope])("","",signal));
 `,
    ],
    {
      env: { HOME: home, FIXTURE: origin.url, HEXYBOT_CODEX_ALL_PROXY: proxy.url },
      timeout: 10000,
    },
  );
  assert.deepEqual(origin.seen, []);
  assert.equal(proxy.seen.length, 2);
});
