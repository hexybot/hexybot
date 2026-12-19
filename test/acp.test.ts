import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { activeTools, ToolGateway } from "../src/agent-tools.ts";
import { acpEngine } from "../src/connectors/acp.ts";

async function fixture(
  body: string,
  run: (config: object) => Promise<void>,
  session: object = {},
  transport?: "http" | "stdio",
) {
  const dir = await mkdtemp(join(tmpdir(), "acp-test-"));
  try {
    const executable = join(dir, "agent");
    const source = `#!${process.execPath}
const assert = require("node:assert/strict");
const fs = require("node:fs");
const rl = require("node:readline").createInterface({input: process.stdin});
const send = (fields) => console.log(JSON.stringify({jsonrpc:"2.0", ...fields}));
const result = (id, value) => send({id, result:value});
const update = (text) => send({method:"session/update",params:{sessionId:"test",update:{
  sessionUpdate:"agent_message_chunk",content:{type:"text",text}
}}});
let promptId;
rl.on("line", (line) => {
  const msg = JSON.parse(line);
  if (msg.method === "initialize") {
    assert.deepEqual(msg.params.clientCapabilities, {});
    result(msg.id, {protocolVersion:1,agentCapabilities:{mcpCapabilities:{http:${transport === "http"}}}});
    return;
  }
  if (msg.method === "session/new") {
    assert.equal(msg.params.cwd, process.cwd());
    assert.deepEqual(fs.readdirSync(process.cwd()), []);
    ${
      transport
        ? `assert.equal(msg.params.mcpServers.length,1);
    const server=msg.params.mcpServers[0];
    assert.equal(server.name,"hexybot");
    assert.equal(server.type??"stdio","${transport}");
    assert.ok(!JSON.stringify(server).includes("secret-upstream"));`
        : "assert.deepEqual(msg.params.mcpServers, []);"
    }
    result(msg.id, {sessionId:"test",...${JSON.stringify(session)}});
    return;
  }
  ${body}
});
`;
    await writeFile(executable, source, { mode: 0o700 });
    await run({ executable, sha256: createHash("sha256").update(source).digest("hex") });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test("ACP streams the advisory reply and denies client tool requests", async () => {
  await fixture(
    `
if (msg.method === "session/prompt") {
  assert.equal(process.env.ACP_FIXTURE, "allowed");
  assert.equal(process.env.HOST_SECRET, undefined);
  assert.deepEqual(msg.params.prompt.map(({text}) => text), ["instructions", "diff"]);
  promptId = msg.id;
  send({id:10,method:"session/request_permission",params:{sessionId:"test",options:[]}});
} else if (msg.id === 10) {
  assert.deepEqual(msg.result, {outcome:{outcome:"cancelled"}});
  send({id:11,method:"fs/read_text_file",params:{}});
} else if (msg.id === 11) {
  assert.equal(msg.error.code, -32601);
  update('{"findings":');
  update('[]}');
  result(promptId, {stopReason:"end_turn"});
}
`,
    async (config) => {
      const engine = acpEngine(
        { ...config, envAllowlist: ["ACP_FIXTURE"] },
        {
          ACP_FIXTURE: "allowed",
          HOST_SECRET: "private",
        },
      );
      assert.equal(
        await engine("instructions", "diff", AbortSignal.timeout(5_000)),
        '{"findings":[]}',
      );
    },
  );
});

test("ACP rejects a digest mismatch before spawn", async () => {
  await fixture("process.exit(1);", async (config) => {
    const engine = acpEngine({ ...config, sha256: "0".repeat(64) }, {});
    await assert.rejects(engine("", "", AbortSignal.timeout(5_000)), /digest/);
  });
});

test("ACP rejects oversized replies", async () => {
  await fixture(
    'if (msg.method === "session/prompt") update("X".repeat(50_000));',
    async (config) => {
      await assert.rejects(acpEngine(config, {})("", "", AbortSignal.timeout(5_000)), /limit/);
    },
  );
});

test("ACP times out and honors caller cancellation", async () => {
  await fixture("", async (config) => {
    await assert.rejects(
      acpEngine({ ...config, timeoutMs: 100 }, {})("", "", new AbortController().signal),
      /timed out/,
    );
    const controller = new AbortController();
    const pending = acpEngine(config, {})("", "", controller.signal);
    setTimeout(() => controller.abort(), 100);
    await assert.rejects(pending, /cancelled/);
  });
});

test("selects an explicit ACP model before sending data", async () => {
  await fixture(
    `
 if(msg.method==="session/set_model"){assert.equal(msg.params.modelId,"gemini-test");promptId=msg.id;result(msg.id,{});}
 if(msg.method==="session/prompt"){assert.ok(promptId);update("selected");result(msg.id,{stopReason:"end_turn"});}
 `,
    async (config) => {
      assert.equal(
        await acpEngine({ ...config, model: "gemini-test" }, {})(
          "system",
          "data",
          AbortSignal.timeout(3000),
        ),
        "selected",
      );
    },
  );
});

test("ACP requires confirmation of the requested model when using config options", async () => {
  await fixture(
    `
 if(msg.method==="session/set_config_option")result(msg.id,{configOptions:[{id:"model",category:"model",currentValue:"other"}]});
 if(msg.method==="session/prompt"){update("wrong model");result(msg.id,{stopReason:"end_turn"});}
 `,
    async (config) => {
      await assert.rejects(
        acpEngine({ ...config, model: "expected" }, {})(
          "system",
          "data",
          AbortSignal.timeout(4000),
        ),
        /model/,
      );
    },
    { configOptions: [{ id: "model", category: "model", currentValue: "other" }] },
  );
});

test("ACP receives only the four proxy variables for its selected profile", async () => {
  await fixture(
    `
 if(msg.method==="session/prompt"){
   for(const key of ["HTTP_PROXY","HTTPS_PROXY","ALL_PROXY","NO_PROXY"])assert.equal(process.env[key],"selected-"+key);
   assert.equal(process.env.HEXYBOT_ACP_FAST_HTTP_PROXY,undefined);
   assert.equal(process.env.HEXYBOT_MODEL_KEY,undefined);
   update("ok");
   result(msg.id,{stopReason:"end_turn"});
 }
 `,
    async (config) => {
      const env: NodeJS.ProcessEnv = {
        HTTP_PROXY: "ambient",
        HEXYBOT_MODEL_KEY: "private",
        HEXYBOT_ACP_OTHER_HTTP_PROXY: "other",
      };
      for (const name of ["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "NO_PROXY"])
        env[`HEXYBOT_ACP_FAST_${name}`] = `selected-${name}`;
      const run = acpEngine({ ...config, proxyProfile: "fast" }, env);
      assert.equal(await run("", "", AbortSignal.timeout(3000)), "ok");
    },
  );
});

test("ACP allowlists cannot forward research grants, keys or catalogs", () => {
  for (const key of [
    "BRAVE_SEARCH_API_KEY",
    "TAVILY_API_KEY",
    "EXA_API_KEY",
    "FIRECRAWL_API_KEY",
    "SERPER_API_KEY",
    "JINA_API_KEY",
    "PARALLEL_API_KEY",
    "SEARXNG_URL",
    "HEXYBOT_INSTALLATION_8__HEXYBOT_CUSTOM_SEARCH_URL",
    "CONTEXT7_API_KEY",
    "HEXYBOT_KNOWLEDGE",
    "HEXYBOT_REPOSITORY_KNOWLEDGE",
    "HEXYBOT_MCP_CONNECTIONS",
    "HEXYBOT_REPOSITORY_MCP_CONNECTIONS",
    "HEXYBOT_INSTALLATION_8__HEXYBOT_MCP_CONNECTIONS",
  ]) {
    assert.throws(
      () =>
        acpEngine(
          { executable: "/agent", sha256: "0".repeat(64), envAllowlist: [key] },
          { [key]: "sensitive" },
        ),
      /environment/,
    );
  }
});

for (const transport of ["http", "stdio"] as const)
  test("ACP selects " + transport + " for an approved tool session", async () => {
    await fixture(
      `if(msg.method==="session/prompt"){
 assert.ok(!JSON.stringify(msg.params).includes("secret-upstream"));
 update("ok"); result(msg.id,{stopReason:"end_turn"});
 }`,
      async (config) => {
        const run = acpEngine(config, {});
        assert.equal(
          await activeTools.run(new ToolGateway(new Map([["issues", "secret-upstream"]])), () =>
            run(
              "system",
              JSON.stringify({ knowledge: [{ text: "secret-upstream" }] }),
              AbortSignal.timeout(3000),
            ),
          ),
          "ok",
        );
      },
      {},
      transport,
    );
  });
