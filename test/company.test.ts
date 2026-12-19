import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { companyConfig } from "../scripts/company.ts";
import { policy } from "../src/automation/policy.ts";

const examplePath = new URL("../examples/company.json", import.meta.url);
const example = JSON.parse(readFileSync(examplePath, "utf8"));

test("company setup writes private policies and receipt routes and refuses to replace them", (t) => {
  const temp = mkdtempSync(join(tmpdir(), "hexy-company-"));
  t.after(() => rmSync(temp, { recursive: true, force: true }));
  const destination = join(temp, "config");
  const run = (args: string[] = []) =>
    spawnSync(
      process.execPath,
      [...args, "scripts/company.ts", "examples/company.json", destination],
      {
        cwd: new URL("../", import.meta.url),
        encoding: "utf8",
      },
    );

  const failure = join(temp, "fail.mjs");
  writeFileSync(
    failure,
    `
    import fs from "node:fs";
    import { syncBuiltinESMExports } from "node:module";
    const write = fs.writeFileSync;
    fs.writeFileSync = (path, ...args) => {
      if (String(path).endsWith("worker-routes.json")) throw Error("Synthetic write failure");
      return write(path, ...args);
    };
    syncBuiltinESMExports();
  `,
  );
  const failedWrite = run(["--import", failure]);
  assert.ifError(failedWrite.error);
  assert.equal(failedWrite.status, 1);
  assert.match(failedWrite.stderr, /Synthetic write failure/);
  assert.deepEqual(readdirSync(temp), ["fail.mjs"]);

  const result = run();
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
  const policies = join(destination, "policies");
  const routesPath = join(destination, "worker-routes.json");
  assert.deepEqual(readdirSync(destination).sort(), ["policies", "worker-routes.json"]);
  assert.deepEqual(readdirSync(policies).sort(), ["api.json", "web.json"]);
  const expectedRoutes = [];
  for (const { alias, repo, repoId } of example.repositories) {
    const path = join(policies, `${alias}.json`);
    const value = policy(JSON.parse(readFileSync(path, "utf8")));
    assert.equal(value.repo, repo);
    assert.equal(value.repoId, repoId);
    assert.equal(value.installation, example.installation);
    assert.deepEqual(value.owners, example.owners);
    assert.equal(value.enabled, false);
    assert.equal(value.mode, "triage");
    assert.equal(value.publicIntake, false);
    if (process.platform !== "win32") assert.equal(statSync(path).mode & 0o777, 0o600);
    expectedRoutes.push({ repo, repoId, installation: example.installation });
  }
  const routeText = readFileSync(routesPath, "utf8");
  assert.deepEqual(JSON.parse(routeText), expectedRoutes);
  assert.equal(routeText.trim().split("\n").length, 1);
  if (process.platform !== "win32") {
    assert.equal(statSync(routesPath).mode & 0o777, 0o600);
    for (const directory of [destination, policies])
      assert.equal(statSync(directory).mode & 0o777, 0o700);
  }

  const webPolicy = join(policies, "web.json");
  writeFileSync(webPolicy, "operator policy");
  writeFileSync(routesPath, "operator routes");
  const retry = run();
  assert.ifError(retry.error);
  assert.equal(retry.status, 1);
  assert.match(retry.stderr, /EEXIST/);
  assert.equal(readFileSync(webPolicy, "utf8"), "operator policy");
  assert.equal(readFileSync(routesPath, "utf8"), "operator routes");
});

test("company setup rejects mixed organizations, duplicates and unexpected settings", () => {
  for (const repo of [
    { repo: "other-org/backend" },
    { repoId: example.repositories[0].repoId },
    { repo: example.repositories[0].repo.toUpperCase() },
    { alias: example.repositories[0].alias },
    { enabled: true },
    { alias: "../unsafe" },
  ]) {
    assert.throws(() =>
      companyConfig({
        ...example,
        repositories: [example.repositories[0], { ...example.repositories[1], ...repo }],
      }),
    );
  }
});
