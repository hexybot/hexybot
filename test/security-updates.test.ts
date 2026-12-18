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
test("private pip security updates preserve unrelated pins and reject ambiguous packages", async () => {
  const pip = securityRule({ ...rule, ecosystem: "pip" });
  const run = (content: string) =>
    securityEngine(pip)(
      "",
      JSON.stringify({ files: [{ path: "requirements.txt", before: "b".repeat(40), content }] }),
      AbortSignal.timeout(1000),
    );
  assert.equal(
    JSON.parse(await run("fixture==1.0.0\r\nother==1.0.0\r\n")).edits[0].content,
    "fixture==1.0.1\r\nother==1.0.0\r\n",
  );
  await assert.rejects(run("fixture==1.0.0\nFixture==1.0.0"));
  await assert.rejects(run("fixture==1.0.0\n-r other.txt"));
});
test("locked npm updates require a pinned integrity and an unambiguous registry leaf", async () => {
  const integrity = `sha512-${Buffer.alloc(64, 1).toString("base64")}`;
  const locked = securityRule({ ...rule, integrity });
  const pkg = {
    version: rule.from,
    resolved: "https://registry.npmjs.org/fixture/-/fixture-1.0.0.tgz",
    integrity: `sha512-${Buffer.alloc(64).toString("base64")}`,
  };
  const manifest = { dependencies: { fixture: rule.from } };
  const run = (leaf: unknown) =>
    securityEngine(locked)(
      "",
      JSON.stringify({
        files: [
          { path: "package.json", content: JSON.stringify(manifest) },
          {
            path: "package-lock.json",
            content: JSON.stringify({
              lockfileVersion: 3,
              packages: { "": manifest, "node_modules/fixture": leaf },
            }),
          },
        ],
      }),
      AbortSignal.timeout(1000),
    );
  const result = JSON.parse(await run(pkg));
  const packages = JSON.parse(result.edits[1].content).packages;
  assert.equal(packages[""].dependencies.fixture, rule.to);
  assert.equal(packages["node_modules/fixture"].integrity, integrity);
  await assert.rejects(run({ ...pkg, resolved: "https://other.example/package" }));
  await assert.rejects(run({ ...pkg, dependencies: { foo: "1" } }));
});
