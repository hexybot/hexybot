import assert from "node:assert/strict";
import { test } from "node:test";
import { securityEngine, securityRule, verifyAlert } from "../src/automation/security-updates.ts";

const rule = { alert: 42, base: "a".repeat(40), name: "fixture", from: "1.0.0", to: "1.0.1" };
test("only an approved direct security upgrade can change the manifest", async () => {
  const approved = securityRule(rule);
  const run = (content: string) =>
    securityEngine(approved)(
      "",
      JSON.stringify({ files: [{ path: "package.json", before: "b".repeat(40), content }] }),
      AbortSignal.timeout(1000),
    );
  const source = '{ "dependencies": { "fixture": "1.0.0" }, "version":"1.0.0" }';
  assert.equal(JSON.parse(await run(source)).edits[0].content, source.replace("1.0.0", "1.0.1"));
  await assert.rejects(run(source.replace("1.0.0", "^1.0.0")));
  await assert.rejects(run(source.replace("1.0.0", "1.0.2")));
  assert.throws(() => securityRule({ ...rule, to: "0.0.9" }));
});
test("closed alerts, unrelated advisories and wrong manifests cannot authorize updates", () => {
  const pkg = { ecosystem: "npm", name: "fixture" };
  const dependency = { package: pkg, manifest_path: "package.json", relationship: "direct" };
  const security_vulnerability = { package: pkg, first_patched_version: { identifier: rule.to } };
  const data = { number: 42, state: "open", dependency, security_vulnerability };
  verifyAlert(rule, data);
  for (const change of [
    { state: "fixed" },
    { dependency: { ...dependency, manifest_path: "other/package.json" } },
    { security_vulnerability: { ...security_vulnerability, package: { ...pkg, name: "other" } } },
    { number: 99 },
  ])
    assert.throws(() => verifyAlert(rule, { ...data, ...change }));
});
