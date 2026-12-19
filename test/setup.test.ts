import assert from "node:assert/strict";
import { once } from "node:events";
import test from "node:test";
import { policy } from "../src/automation/policy.ts";
import { setupPage, starterPolicy } from "../src/automation/setup.ts";

test("local onboarding creates disabled policies and scopes the Actions setup to the repository", () => {
  const data = new URLSearchParams({
    repo: "octo/project",
    repoId: "701",
    ownerId: "23",
    installation: "42",
    user: "9",
    provider: "openai",
    maxCalls: "15",
    target: "gateway",
  });
  const starter = starterPolicy(data);
  const result = policy(starter);
  assert.equal(result.enabled, false);
  assert.equal(result.tenant, "42/701");
  assert.equal(result.maxCalls, 15);
  assert.deepEqual(result.owners, [9]);
  assert.match(setupPage(data), /policy.json/);
  data.set("target", "actions");
  const html = setupPage(data);
  assert.match(html, /\["23\/701"\]/);
  assert.match(html, /octo\/project\/settings\/environments/);
  assert.doesNotMatch(html, /policy.json/);
  for (const invalid of [
    "octo/project<script>",
    "octo/project<SCRIPT>",
    "octo/project<ScRiPt src=x>",
  ]) {
    data.set("repo", invalid);
    assert.throws(() => starterPolicy(data));
    const rejected = setupPage(data);
    assert.match(rejected, /No settings were applied/);
    assert.ok(!rejected.toLowerCase().includes("octo/project"));
  }
});

test("an optional CLI lookup fills numeric IDs and flags private repository limits", async () => {
  const { discoverRepository } = await import("../src/automation/setup.ts");
  const found = discoverRepository("octo/project", (path) =>
    path === "user"
      ? { id: 9 }
      : { id: 701, full_name: "octo/project", private: true, owner: { id: 23 } },
  );
  const page = setupPage(new URLSearchParams({ target: "actions" }), found);
  assert.match(page, /value="701"/);
  assert.match(page, /value="23"/);
  assert.match(page, /private repository/i);
  assert.throws(
    () =>
      discoverRepository("../malicious", () => {
        throw Error("no lookup");
      }),
    /Invalid repository/,
  );
});

test("the local setup service requires auth, downloads a validated policy and removes its password", {
  timeout: 20000,
  skip: process.platform === "win32",
}, async (t) => {
  const { spawn } = await import("node:child_process");
  const { readFileSync, existsSync } = await import("node:fs");
  const child = spawn(process.execPath, ["scripts/codex-panel.ts"], {
    env: { PATH: process.env.PATH, HOME: "/nonexistent" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  t.after(() => {
    child.kill();
  });
  const [message] = await once(child.stdout, "data");
  const [url, info] = String(message).split("\n");
  const file = info?.split("Password file ")[1];
  assert.ok(url && file);
  const authorization = `Basic ${Buffer.from(`operator:${readFileSync(file, "utf8").trim()}`).toString("base64")}`;
  const headers = { authorization };
  assert.equal((await fetch(url)).status, 401);
  assert.match(await (await fetch(url, { headers })).text(), /Where will HexyBot run/);
  const query = new URLSearchParams({
    repo: "octo/demo",
    repoId: "1",
    installation: "2",
    user: "3",
    provider: "openai",
    maxCalls: "10",
    start: "23:00",
    end: "06:00",
    zone: "UTC",
  });
  const response = await fetch(`${url}/policy.json?${query}`, { headers });
  assert.match(response.headers.get("content-disposition") ?? "", /attachment/);
  const config = policy(await response.json());
  assert.equal(config.enabled, false);
  assert.equal(config.routing?.windows.default?.start, "23:00");
  query.set("zone", "invalid");
  assert.equal((await fetch(`${url}/policy.json?${query}`, { headers })).status, 400);
  const recipes = await fetch(`${url}/recipes.json?repo=org%2Fdemo&repoId=7&recipe=ci`, {
    headers,
  });
  assert.equal(recipes.status, 200);
  assert.deepEqual((await recipes.json()).recipes, ["ci"]);
  assert.equal(
    (await fetch(`${url}/recipes.json?repo=org%2Fdemo&repoId=7&recipe=delete`, { headers })).status,
    400,
  );
  const closed = once(child, "exit");
  child.kill();
  await closed;
  assert.equal(existsSync(file), false);
});

test("recipe setup suggests local matches, shows a sample and downloads only a validated selection", () => {
  for (const marker of ["<script>", "<SCRIPT>", "<ScRiPt src=x>", "confidential-demo"]) {
    const select = new URLSearchParams({ target: "recipes", goal: `review CI for ${marker}` });
    const page = setupPage(select);
    assert.match(page, /Engineering recipes/);
    assert.match(page, /value="ci" checked/);
    assert.ok(!page.toLowerCase().includes(marker.toLowerCase()));
  }
  const query = new URLSearchParams({
    target: "recipes",
    recipe: "ci",
    repo: "org/demo",
    repoId: "7",
    preview: "1",
  });
  const preview = setupPage(query);
  assert.match(preview, /Run 42/);
  assert.match(preview, /recipes.json/);
  assert.doesNotMatch(preview, /Incident #17/);
  query.set("recipe", "deploy");
  assert.doesNotMatch(setupPage(query), /recipes.json/);
});
