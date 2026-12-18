import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { gatewayEngine } from "../src/automation/gateway.ts";
import { gatewayModels } from "../src/automation/models.ts";

test("Claude Code uses a pinned headless client with no shell, tools or gateway keys", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "hexy-native-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const executable = join(dir, "client");
  const stub = `#!${process.execPath}
 import assert from "node:assert/strict";
 import {readFileSync} from "node:fs";
 const args=process.argv.slice(2);
 assert.equal(process.env.HEXYBOT_STATE_SECRET,undefined);
 assert.equal(process.env.HOME,undefined);
 assert.equal(process.env.HTTPS_PROXY,"http://proxy.invalid");
 assert.equal(process.env.HTTP_PROXY,undefined);
 for(const key of ["--safe-mode","--no-session-persistence","--strict-mcp-config","--print"])assert.ok(args.includes(key));
 assert.equal(args[args.indexOf("--tools")+1],"");
 assert.equal(args[args.indexOf("--model")+1],"sonnet");
 assert.deepEqual(JSON.parse(readFileSync(0,"utf8")),{system:"system",data:"synthetic input"});
 console.log(JSON.stringify({type:"result",subtype:"success",is_error:false,result:"mock"}));
 `;
  writeFileSync(executable, stub, { mode: 0o700 });
  const agent = { executable, sha256: createHash("sha256").update(stub).digest("hex") };
  const { profiles } = gatewayModels("claude-code", "sonnet", { agent });
  const profile = profiles.get("default");
  assert.ok(profile);
  const engine = gatewayEngine(profile, "1/2", {
    HEXYBOT_STATE_SECRET: "fake",
    HEXYBOT_CLAUDE_CODE_DEFAULT_HTTPS_PROXY: "http://proxy.invalid",
    HTTP_PROXY: "ambient",
  });
  assert.equal(await engine("system", "synthetic input", AbortSignal.timeout(4000)), "mock");
  writeFileSync(executable, "changed");
  await assert.rejects(engine("system", "data", AbortSignal.timeout(4000)), /digest mismatch/);
});
