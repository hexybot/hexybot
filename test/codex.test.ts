import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { policy } from "../src/automation/policy.ts";

const base = JSON.parse(readFileSync("examples/installation.json", "utf8"));
const config = {
  ...base,
  provider: "codex",
  credentials: ["first", "second"],
  profiles: {
    fast: { provider: "openai", model: "test", secret: "HEXYBOT_MODEL_KEY_FAST" },
    deep: { provider: "codex", model: "deep", credentials: ["second"] },
  },
  routes: { ci: "fast", draft: "deep" },
};
test("gateway defaults and task routes bind ordered credentials to the policy revision", () => {
  const p = policy(config);
  assert.deepEqual(p.routes.triage.credentials, ["first", "second"]);
  assert.equal(p.routes.ci?.provider, "openai");
  assert.deepEqual(p.routes.draft.credentials, ["second"]);
  assert.notEqual(p.revision, policy({ ...config, credentials: ["second", "first"] }).revision);
  assert.notEqual(p.revision, policy({ ...config, routes: { draft: "deep" } }).revision);
  const single = policy({ ...base, provider: "codex", credentials: ["one"] });
  assert.deepEqual(single.routes.triage, single.routes.draft);
  for (const credentials of [[], ["bad/path"], ["a", "a"], [null], undefined])
    assert.throws(() => policy({ ...config, credentials }));
  assert.throws(() => policy({ ...base, credentials: ["one"] }));
  assert.throws(() => policy({ ...config, routes: { ci: "missing" } }));
});
test("gateway accepts API key sets and pinned ACP models only on configured tasks", () => {
  const agent = { executable: "/opt/isolated/agy", sha256: "a".repeat(64) };
  const p = policy({
    ...base,
    profiles: {
      gemini: { provider: "acp", model: "gemini-test", agent },
      go: {
        provider: "pi/opencode-go",
        model: "test",
        secrets: ["HEXYBOT_MODEL_KEY_A", "HEXYBOT_MODEL_KEY_B"],
      },
    },
    routes: { fix: "gemini", implement: "go" },
  });
  assert.equal(p.routes.fix?.provider, "acp");
  assert.equal(p.routes.implement?.provider, "pi/opencode-go");
  assert.throws(() =>
    policy({
      ...base,
      profiles: {
        bad: { provider: "acp", model: "default", agent: { ...agent, envAllowlist: ["HOME"] } },
      },
    }),
  );
});

test("only explicit exhaustion advances once in order and charges the fallback", async () => {
  const { ordered, withQuota } = await import("../src/provider-credentials.ts");
  for (const [status, code, retry] of [
    [429, "usage_limit_reached", true],
    [429, "rate_limit_exceeded", false],
    [401, "insufficient_quota", false],
    [402, "", true],
    [503, "", false],
  ] as const) {
    const calls: string[] = [];
    const engine = ordered([
      withQuota(
        (request) => async () => {
          calls.push("first");
          await request("https://example.invalid");
          throw Error("failed");
        },
        async () => Response.json({ error: { code } }, { status }),
      ),
      async () => {
        calls.push("second");
        return "ok";
      },
    ]);
    const result = engine("", "", AbortSignal.timeout(2000), async () => {
      calls.push("reserve");
    });
    if (retry) assert.equal(await result, "ok");
    else await assert.rejects(result);
    assert.deepEqual(calls, retry ? ["first", "reserve", "second"] : ["first"]);
  }
});
test("encrypted logins are bound to tenant and name", async () => {
  const { vault } = await import("../src/codex.ts");
  const secret = "x".repeat(40);
  const login = {
    type: "oauth" as const,
    refresh: "synthetic-refresh",
    access: "synthetic-access",
    expires: 1,
  };
  const a = vault("1/2", "one", secret);
  const encoded = a.encrypt(login);
  assert.ok(!encoded.includes(login.refresh));
  assert.deepEqual(a.decrypt(encoded), login);
  for (const other of [
    vault("2/2", "one", secret),
    vault("1/2", "two", secret),
    vault("1/2", "one", "y".repeat(40)),
  ])
    assert.throws(() => other.decrypt(encoded));
});

test("headless Pi refresh persists, quota advances and revoked credentials stop without leaking", async () => {
  const { mkdtempSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { spawnSync } = await import("node:child_process");
  const home = mkdtempSync(join(tmpdir(), "hexy-codex-"));
  try {
    const run = spawnSync(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `
 import assert from "node:assert/strict";
 import {mkdirSync,writeFileSync,readFileSync} from "node:fs";
 import {vault,account} from "./src/codex.ts";
 import {policy} from "./src/automation/policy.ts";
 import {gatewayEngine} from "./src/automation/gateway.ts";

 const p=policy({...JSON.parse(readFileSync("examples/installation.json")),provider:"codex",credentials:["one","two"]});
 const dir=process.env.HOME+"/.hexybot/";
 mkdirSync(dir,{mode:0o700});
 const secret="s".repeat(40);
 const token=name=>"a."+Buffer.from(JSON.stringify({"https://api.openai.com/auth":{chatgpt_account_id:name}})).toString("base64url")+".b";
 const scopes=p.routes.triage.credentials.map(name=>{
 const scope=vault(p.tenant,name,secret);
 writeFileSync(dir+scope.id+".json",scope.encrypt({type:"oauth",access:token(name),refresh:"synthetic",expires:name==="one"?1:Date.now()+3600000}),{mode:0o600});
 return scope;
 });
 const astra={...p.routes.triage,model:"gpt-6.3-astra",credentials:["two"]};
 const build=effort=>gatewayEngine(astra,p.tenant,{HEXYBOT_CODEX_SECRET:secret,HEXYBOT_CODEX_REASONING_EFFORT:effort});
 const efforts=[];
 globalThis.fetch=async(_,opts)=>{
 const {zstdDecompressSync}=await import("node:zlib");
 const body=new Headers(opts.headers).get("content-encoding")==="zstd"?zstdDecompressSync(opts.body):Buffer.from(opts.body);
 efforts.push(JSON.parse(body.toString()).reasoning?.effort);
 return new Response("",{status:400});
 };
 for(const effort of [undefined,"medium","high"])await assert.rejects(build(effort)("system","data",AbortSignal.timeout(4000)));
 assert.deepEqual(efforts,[undefined,"medium","high"]);
 for(const invalid of ["off","invalid",""])assert.throws(()=>build(invalid),/reasoning effort/);
 const {TransientRequestError}=await import("./src/transient.ts");
 globalThis.fetch=async()=>new Response("synthetic-private",{status:503});
 const temporary=gatewayEngine(p.routes.triage,p.tenant,{HEXYBOT_CODEX_SECRET:secret});
 await assert.rejects(temporary("system","data",AbortSignal.timeout(2000)),err=>err instanceof TransientRequestError&&!err.message.includes("synthetic-private"));
 assert.equal(await account("status",scopes[0]),"connected");
 const started=Promise.withResolvers();
 const release=Promise.withResolvers();
 let requests=0;
 globalThis.fetch=async()=>{requests++;started.resolve();await release.promise;return new Response("unavailable",{status:503});};
 const busy=gatewayEngine(p.routes.triage,p.tenant,{HEXYBOT_CODEX_SECRET:secret});
 const first=busy("","",AbortSignal.timeout(5000));
 await started.promise;
 const controller=new AbortController();
 const cancelled=busy("","",controller.signal);
 controller.abort();
 await assert.rejects(cancelled,{name:"AbortError"});
 const third=busy("","",AbortSignal.timeout(5000));
 await new Promise(resolve=>setImmediate(resolve));
 assert.equal(requests,1);
 release.resolve();
 await assert.rejects(first,TransientRequestError);
 await assert.rejects(third,TransientRequestError);
 assert.equal(requests,2);
 let calls=[];
 globalThis.fetch=async(url,opts)=>{
 if(String(url).includes("/oauth/token")){
 calls.push("refresh");
 return Response.json({access_token:token("one"),refresh_token:"rotated",expires_in:3600});
 }
 const first=new Headers(opts.headers).get("authorization")==="Bearer "+token("one");
 calls.push(first?"one":"two");
 return Response.json({error:{type:first?"usage_limit_reached":"invalid_token"}},{status:first?429:401});
 };
 const engine=gatewayEngine(p.routes.triage,p.tenant,{HEXYBOT_CODEX_SECRET:secret});
 await assert.rejects(engine("system","data",AbortSignal.timeout(4000),async()=>{calls.push("reserve")}),/Incomplete Codex response/);
 assert.deepEqual(calls,["refresh","one","reserve","two"]);
 assert.equal(scopes[0].decrypt(readFileSync(dir+scopes[0].id+".json","utf8")).refresh,"rotated");
 assert.equal(await account("status",scopes[1]),"reauthentication required");
 await account("logout",scopes[0]);
 await assert.rejects(account("status",scopes[0]));
 `,
      ],
      { env: { HOME: home }, encoding: "utf8", timeout: 10000 },
    );
    assert.equal(run.status, 0, run.stderr);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("gateway key order is honored across coding providers without accepting HTTP failures", async (t) => {
  const { gatewayEngine } = await import("../src/automation/gateway.ts");
  const { piCatalog } = await import("../src/pi.ts");
  const { Exhausted } = await import("../src/provider-credentials.ts");
  const original = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = original;
  });
  for (const provider of [
    "command-code",
    "openai",
    "pi/zai",
    "pi/zai-coding-cn",
    "pi/minimax",
    "pi/minimax-cn",
    "pi/deepseek",
    "pi/opencode-go",
  ]) {
    const model = provider.startsWith("pi/") ? piCatalog(provider.slice(3))[0] : undefined;
    const p = policy({
      ...base,
      provider,
      model,
      secrets: ["HEXYBOT_MODEL_KEY_A", "HEXYBOT_MODEL_KEY_B"],
    });
    const seen: string[] = [];
    globalThis.fetch = async (url, init) => {
      const headers = new Request(url, init).headers;
      seen.push(headers.get("authorization") ?? headers.get("x-api-key") ?? "");
      const code = provider.startsWith("pi/zai")
        ? "1113"
        : provider.startsWith("pi/minimax")
          ? 2056
          : "insufficient_quota";
      return Response.json({ error: { code } }, { status: 429 });
    };
    const run = gatewayEngine(p.routes.triage, p.tenant, {
      HEXYBOT_MODEL_KEY_A: "fixture-a",
      HEXYBOT_MODEL_KEY_B: "fixture-b",
    });
    await assert.rejects(run("test", "{}", AbortSignal.timeout(3000)), Exhausted, provider);
    assert.deepEqual(
      seen.map((key) => key.replace(/^Bearer /, "")),
      ["fixture-a", "fixture-b"],
      provider,
    );
  }
});

test("malformed quota fields and conflicting codes cannot authorize another account", async () => {
  const { ordered, withQuota } = await import("../src/provider-credentials.ts");
  for (const error of [
    { code: [1113] },
    { code: "rate_limit_exceeded", type: "insufficient_quota" },
    { code: {}, type: "usage_limit_reached" },
  ]) {
    const run = ordered([
      withQuota(
        (request) => async () => {
          await request("https://example.invalid");
          throw Error("denied");
        },
        async () => Response.json({ error }, { status: 403 }),
        "pi/zai",
      ),
      async () => "unexpected",
    ]);
    await assert.rejects(run("", "", AbortSignal.timeout(1000)), /denied/);
  }
});

test("temporary Pi errors remain retryable without disclosing response text or switching keys", async (t) => {
  const { gatewayEngine } = await import("../src/automation/gateway.ts");
  const { TransientRequestError } = await import("../src/transient.ts");
  const { piCatalog } = await import("../src/pi.ts");
  const p = policy({
    ...base,
    provider: "pi/deepseek",
    model: piCatalog("deepseek")[0],
    secrets: ["HEXYBOT_MODEL_KEY_A", "HEXYBOT_MODEL_KEY_B"],
  });
  const original = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = original;
  });
  for (const status of [429, 503]) {
    let calls = 0;
    globalThis.fetch = async () => {
      calls++;
      return Response.json(
        { error: { code: "rate_limit_exceeded", message: "synthetic-private" } },
        { status },
      );
    };
    const run = gatewayEngine(p.routes.triage, p.tenant, {
      HEXYBOT_MODEL_KEY_A: "first",
      HEXYBOT_MODEL_KEY_B: "second",
    });
    await assert.rejects(
      run("", "", AbortSignal.timeout(5000)),
      (e) => e instanceof TransientRequestError && !e.message.includes("synthetic-private"),
    );
    assert.equal(calls, 1);
  }
});

test("cancellation wins against late success and quota, and a denied reservation stops fallback", async () => {
  const { ordered, Exhausted } = await import("../src/provider-credentials.ts");
  for (const success of [true, false]) {
    const controller = new AbortController();
    const run = ordered([
      async () => {
        controller.abort();
        if (success) return "late";
        throw new Exhausted();
      },
    ]);
    await assert.rejects(run("", "", controller.signal), { name: "AbortError" });
  }
  const run = ordered([
    async () => {
      throw new Exhausted();
    },
    async () => assert.fail("unreserved request"),
  ]);
  await assert.rejects(
    run("", "", AbortSignal.timeout(1000), async () => {
      throw Error("budget");
    }),
    /budget/,
  );
});

test("only pre-connection failures are retryable and oversized errors cannot trigger fallback", async () => {
  const { withQuota } = await import("../src/provider-credentials.ts");
  const { TransientRequestError } = await import("../src/transient.ts");
  const { chat, route } = await import("../src/review.ts");
  for (const code of ["ECONNREFUSED", "EAI_AGAIN", "UND_ERR_CONNECT_TIMEOUT", "ECONNRESET"]) {
    const engine = withQuota(
      (request) => chat(route("openai"), "synthetic", request),
      async () => {
        throw new TypeError("private endpoint", { cause: { code } });
      },
    );
    await assert.rejects(
      engine("", "", AbortSignal.timeout(1000)),
      (err) =>
        err instanceof Error &&
        !err.message.includes("private endpoint") &&
        err instanceof TransientRequestError === (code !== "ECONNRESET"),
    );
  }
  let cancelled = false;
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(
        new TextEncoder().encode(
          JSON.stringify({ error: { code: "insufficient_quota", message: "x".repeat(17000) } }),
        ),
      );
    },
    cancel() {
      cancelled = true;
    },
  });
  const engine = withQuota(
    (request) => chat(route("openai"), "synthetic", request),
    async () => new Response(stream, { status: 403 }),
  );
  await assert.rejects(
    engine("", "", AbortSignal.timeout(1000)),
    /^Error: Model provider returned HTTP 403\.$/,
  );
  assert.equal(cancelled, true);
});

test("gateway saves the last request, waits at zero and restores the primary after reset", async (t) => {
  const { gatewayEngine } = await import("../src/automation/gateway.ts");
  const { TransientRequestError } = await import("../src/transient.ts");
  t.mock.timers.enable({ apis: ["Date"], now: 100000 });
  const seen: string[] = [];
  t.mock.method(globalThis, "fetch", async (_url: string, init: RequestInit) => {
    seen.push(JSON.parse(String(init.body)).model);
    return Response.json(
      { choices: [{ finish_reason: "stop", message: { content: "ok" } }] },
      {
        headers: {
          "x-ratelimit-remaining-requests": seen.length === 1 ? "1" : "0",
          "x-ratelimit-reset-requests": "1m30s",
        },
      },
    );
  });
  const raw = { ...base, provider: "openai", model: "primary", backupModel: "backup" };
  const p = policy(raw);
  assert.notEqual(p.revision, policy({ ...raw, backupModel: "other" }).revision);
  assert.throws(() => policy({ ...raw, backupModel: "primary" }));
  const engine = gatewayEngine(p.routes.triage, p.tenant, { OPENAI_API_KEY: "fixture" });
  const run = () => engine("", "", AbortSignal.timeout(3000));
  for (let i = 0; i < 3; i++) assert.equal(await run(), "ok");
  await assert.rejects(run(), (e) => e instanceof TransientRequestError && e.retryAt === 190000);
  t.mock.timers.tick(90000);
  await run();
  assert.deepEqual(seen, ["primary", "backup", "primary", "primary"]);
});

test("throttling delays the queue without rotating accounts", async () => {
  const { withQuota, ordered } = await import("../src/provider-credentials.ts");
  const { TransientRequestError } = await import("../src/transient.ts");
  const engine = ordered([
    withQuota(
      (request) => async () => {
        await request("https://example.invalid");
        return "";
      },
      async () => new Response("", { status: 429, headers: { "Retry-After": "120" } }),
    ),
    async () => assert.fail(),
  ]);
  const start = Date.now();
  await assert.rejects(
    engine("", "", AbortSignal.timeout(3000)),
    (e) => e instanceof TransientRequestError && (e.retryAt ?? 0) >= start + 120000,
  );
});

test("token hints require a valid reset and stay local to one gateway engine", async (t) => {
  const { gatewayEngine } = await import("../src/automation/gateway.ts");
  const seen: string[] = [];
  t.mock.method(globalThis, "fetch", async (_url: string, init: RequestInit) => {
    seen.push(JSON.parse(String(init.body)).model);
    return Response.json(
      {
        choices: [{ finish_reason: "stop", message: { content: "ok" } }],
      },
      {
        headers: {
          "x-ratelimit-remaining-tokens": "512",
          "x-ratelimit-reset-tokens": seen.length === 1 ? "invalid" : "30s",
        },
      },
    );
  });
  const p = policy({
    ...config,
    profiles: { ...config.profiles, fast: { ...config.profiles.fast, backupModel: "spare" } },
  });
  const profile = p.routes.ci;
  assert.ok(profile);
  const create = (tenant: string) =>
    gatewayEngine(profile, tenant, { HEXYBOT_MODEL_KEY_FAST: "fixture" });
  const first = create("first");
  for (const engine of [first, first, create("second"), first]) {
    await engine("", "", AbortSignal.timeout(3000));
  }
  assert.deepEqual(seen, ["test", "test", "test", "spare"]);
  assert.throws(() => policy({ ...config, backupModel: "spare" }));
});
