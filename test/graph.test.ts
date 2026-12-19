import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { snapshot } from "../src/core.ts";
import { GitHub } from "../src/github.ts";
import { buildGraph, callers } from "../src/quality/graph.ts";

const scope = {
  repository: "42/repo",
  tree: "a".repeat(40),
  policy: "b".repeat(64),
  engine: "c".repeat(64),
  parser: "d".repeat(64),
  platform: "linux-x64",
  prefix: "repo",
  paths: ["lib.ts", "lib.test.ts"],
};
const node = (path: string, name: string, line: number) => ({
  id: `repo/${path}::${name}`,
  repo_prefix: "repo",
  file_path: `repo/${path}`,
  absolute_file_path: `/private/location/${path}`,
  name,
  start_line: line,
  end_line: line,
  source: "do not cache",
});
const nodes = [node("lib.ts", "minimum", 1), node("lib.test.ts", "testMinimum", 2)];
const edge = {
  from: nodes[1]?.id,
  to: nodes[0]?.id,
  line: 2,
  file_path: "repo/lib.test.ts",
  kind: "calls",
  tier: "ast",
  origin: "ast_resolved",
};
const data = { nodes, edges: [edge], total_nodes: 2, total_edges: 1, truncated: false };

test("portable caller map drops source and absolute paths and requires trusted provenance", () => {
  const map = buildGraph(scope, data);
  assert.doesNotMatch(map.contents, /private|location|do not cache/);
  assert.deepEqual(
    buildGraph(scope, {
      ...data,
      nodes: nodes
        .map((n) => ({ ...n, absolute_file_path: `/another/root/${n.file_path}` }))
        .reverse(),
    }),
    map,
  );
  assert.deepEqual(callers(scope, map.checksum, map.contents, "minimum"), [
    { path: "lib.test.ts", line: 2, name: "testMinimum", target: "lib.ts", start: 1 },
  ]);
  for (const field of [
    "repository",
    "tree",
    "policy",
    "engine",
    "parser",
    "platform",
    "prefix",
    "paths",
  ]) {
    assert.equal(
      callers(
        { ...scope, [field]: field === "paths" ? ["lib.ts"] : "e".repeat(40) },
        map.checksum,
        map.contents,
        "minimum",
      ),
      undefined,
    );
  }
  assert.equal(callers(scope, map.checksum, `${map.contents} `, "minimum"), undefined);
  assert.equal(callers(scope, "0".repeat(64), map.contents, "minimum"), undefined);
});
test("rejects foreign, excluded, truncated, unresolved and inconsistent graph records", () => {
  for (const patch of [
    { truncated: true },
    { total_nodes: 3 },
    { nodes: [nodes[0], nodes[0]] },
    { nodes: [{ ...nodes[0], repo_prefix: "other" }, nodes[1]] },
    { nodes: [{ ...nodes[0], file_path: "repo/.env" }, nodes[1]] },
    { edges: [{ ...edge, from: "missing" }] },
    { edges: [{ ...edge, line: 100 }] },
    { edges: [{ ...edge, tier: "guess" }] },
  ])
    assert.throws(() => buildGraph(scope, { ...data, ...patch }));
  assert.throws(() => buildGraph({ ...scope, paths: ["lib.ts"] }, data));
});

test("CLI rejects dirty, renamed and untracked graph inputs and falls back on stale data", () => {
  const dir = mkdtempSync(join(tmpdir(), "hex-graph-"));
  const cwd = join(dir, "repo");
  mkdirSync(cwd);
  const cli = fileURLToPath(
    new URL(process.env.TEST_DIST ? "../dist/cli.js" : "../src/cli.ts", import.meta.url),
  );
  const git = (...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
  const invoke = (...args: string[]) =>
    spawnSync(process.execPath, [cli, ...args], { cwd, encoding: "utf8" });
  try {
    git("init", "-q");
    writeFileSync(join(cwd, "lib.ts"), "export function minimum() {}");
    writeFileSync(
      join(cwd, "lib.test.ts"),
      "import {minimum} from './lib';\nfunction testMinimum(){ minimum() }",
    );
    git("add", ".");
    git(
      "-c",
      "user.name=Fixture",
      "-c",
      "user.email=test@example.invalid",
      "commit",
      "-qm",
      "initial",
    );
    const trusted = { ...scope, tree: git("rev-parse", "HEAD^{tree}") };
    writeFileSync(join(dir, "scope"), JSON.stringify(trusted));
    writeFileSync(join(dir, "raw"), JSON.stringify(data));
    const build = () => invoke("graph", "../scope", "../raw");
    const map = build();
    assert.equal(map.status, 0, map.stderr);
    writeFileSync(join(dir, "map"), map.stdout);
    const query = () =>
      JSON.parse(
        invoke("callers", "../scope", "../map", JSON.parse(map.stdout).checksum, "minimum").stdout,
      );
    assert.equal(query().hit, true);
    const profile = join(dir, "profile");
    const config = {
      root: cwd,
      scope: trusted,
      checksum: JSON.parse(map.stdout).checksum,
      map: join(dir, "map"),
    };
    writeFileSync(profile, JSON.stringify(config));
    const preview = () =>
      JSON.parse(invoke("review", "--staged", "--dry-run", "--json", "--graph", profile).stdout)
        .snapshot;
    writeFileSync(join(cwd, "lib.ts"), "export function minimum() { return 1; }");
    git("add", "lib.ts");
    assert.deepEqual(preview().callers, [
      {
        path: "lib.ts",
        symbol: "minimum",
        caller: "testMinimum",
        callerPath: "lib.test.ts",
        line: 2,
      },
    ]);
    writeFileSync(profile, JSON.stringify({ ...config, checksum: "0".repeat(64) }));
    assert.equal(preview().callers, undefined);
    writeFileSync(profile, JSON.stringify({ ...config, root: dir }));
    assert.equal(preview().callers, undefined);
    writeFileSync(profile, JSON.stringify(config));
    git("rm", "-q", "lib.test.ts");
    assert.equal(preview().callers, undefined);
    git("restore", "--staged", "--worktree", "--", "lib.ts", "lib.test.ts");
    const external = () =>
      JSON.parse(invoke("callers", "../scope", "../cached", "@../manifest", "minimum").stdout);
    writeFileSync(join(dir, "cached"), map.stdout);
    writeFileSync(
      join(dir, "manifest"),
      JSON.stringify({ tree: trusted.tree, checksum: JSON.parse(map.stdout).checksum }),
    );
    assert.equal(external().mode, "exact");

    writeFileSync(join(cwd, "readme"), "different commit");
    git("add", ".");
    git(
      "-c",
      "user.name=Fixture",
      "-c",
      "user.email=test@example.invalid",
      "commit",
      "-qm",
      "unrelated",
    );
    assert.equal(query().mode, "partial");
    assert.equal(query().matches.length, 1);
    assert.equal(external().mode, "partial");
    const updated = { ...trusted, tree: git("rev-parse", "HEAD^{tree}") };
    writeFileSync(join(dir, "updated"), JSON.stringify(updated));
    const fresh = invoke("graph", "../updated", "../raw");
    writeFileSync(join(dir, "cached"), fresh.stdout);
    assert.equal(external().mode, "search");
    writeFileSync(
      join(dir, "manifest"),
      JSON.stringify({ tree: updated.tree, checksum: JSON.parse(fresh.stdout).checksum }),
    );
    assert.equal(external().mode, "exact");

    writeFileSync(
      join(cwd, "lib.test.ts"),
      "// updated\nimport {minimum} from './lib';\nfunction testMinimum(){ minimum() }",
    );
    git("add", ".");
    git(
      "-c",
      "user.name=Fixture",
      "-c",
      "user.email=test@example.invalid",
      "commit",
      "-qm",
      "edit caller",
    );
    writeFileSync(
      join(dir, "updated"),
      JSON.stringify({ ...trusted, tree: git("rev-parse", "HEAD^{tree}") }),
    );
    assert.equal(invoke("graph", "../updated", "../raw").status, 1);
    assert.equal(query().matches.length, 0);
    assert.deepEqual(
      query().candidates.map((r: { line: number }) => r.line),
      [2, 3],
    );
    assert.equal(query().mode, "partial");
    const missing = invoke("callers", "../scope", "../missing", "0".repeat(64), "minimum");
    assert.equal(JSON.parse(missing.stdout).mode, "search");

    writeFileSync(join(cwd, "lib.ts"), "changed");
    assert.equal(query().hit, false);
    assert.equal(build().status, 1);
    git("mv", "lib.ts", "other.ts");
    assert.equal(query().hit, false);
    git(
      "-c",
      "user.name=Fixture",
      "-c",
      "user.email=test@example.invalid",
      "commit",
      "-qm",
      "rename",
    );
    assert.equal(query().hit, false);
    writeFileSync(
      join(dir, "scope"),
      JSON.stringify({ ...trusted, tree: git("rev-parse", "HEAD^{tree}") }),
    );
    assert.equal(build().status, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("hosted map uses the merge base, verifies changed trees and never reads another tenant", async () => {
  const raw = [{ path: "lib.ts", patch: "@@ -1 +1 @@\n-old\n+new" }];
  const input = snapshot(raw);
  const graph = buildGraph(scope, data);
  const callerText = Buffer.from(
    "import { minimum } from './lib';\nexport function testMinimum() { return minimum(1, 2); }\n",
  );
  const { gitHash } = await import("../src/drafts/tree.ts");
  const callerBlob = gitHash("blob", callerText);
  const blobs = [callerBlob, "2".repeat(40)];
  const contents = JSON.stringify({ tree: scope.tree, blobs, graph: graph.contents });
  const config = {
    repo: "org/repo",
    repositoryId: 45,
    scope,
    checksum: createHash("sha256").update(contents).digest("hex"),
    blob: "9".repeat(40),
  };
  const auth = { number: 1, base: "4".repeat(40), head: "5".repeat(40), commentId: 6 };
  const ctx = {
    repo: config.repo,
    event: { repository: { id: 45 } },
    actor: "user",
    triggeringActor: "user",
  };
  let count = 0;
  let tree = scope.tree;
  let truncated = false;
  let actualCallerBlob = callerBlob;
  const api = new GitHub("fake", async (url) => {
    count++;
    const path = new URL(String(url)).pathname;
    if (path.endsWith(`/git/blobs/${config.blob}`))
      return Response.json({
        sha: config.blob,
        encoding: "base64",
        content: Buffer.from(JSON.stringify({ contents })).toString("base64"),
      });
    if (path.endsWith(`/compare/${auth.base}...${auth.head}`))
      return Response.json({ merge_base_commit: { commit: { tree: { sha: tree } } } });
    if (path.endsWith(`/git/trees/${tree}`))
      return Response.json({
        sha: tree,
        truncated,
        tree: [...scope.paths]
          .sort()
          .map((path, i) => ({ type: "blob", mode: "100644", path, sha: blobs[i] })),
      });
    if (path.endsWith("/contents/lib.test.ts")) {
      assert.equal(new URL(String(url)).searchParams.get("ref"), auth.head);
      return Response.json({
        type: "file",
        path: "lib.test.ts",
        sha: actualCallerBlob,
        encoding: "base64",
        content: callerText.toString("base64"),
      });
    }
    throw Error();
  });
  const read = () => api.reviewHints(ctx, auth, raw, input, config);
  await assert.rejects(api.reviewHints(ctx, auth, raw, input, { ...config, repositoryId: 46 }));
  assert.equal(count, 0);
  assert.equal((await read())?.[0]?.caller, "testMinimum");
  assert.equal(count, 2);
  assert.match(
    (await api.reviewHints(ctx, auth, raw, input, config, true))?.[0]?.excerpt?.content ?? "",
    /minimum\(1, 2\)/,
  );
  actualCallerBlob = "a".repeat(40);
  assert.equal(
    (await api.reviewHints(ctx, auth, raw, input, config, true))?.[0]?.excerpt,
    undefined,
  );
  count = 2;
  tree = "6".repeat(40);
  assert.equal((await read())?.[0]?.caller, "testMinimum");
  assert.equal(count, 5);
  blobs[0] = "8".repeat(40);
  assert.equal(await read(), undefined);
  truncated = true;
  await assert.rejects(read());
  const adjacent = snapshot([{ path: "lib.ts", patch: "@@ -1,2 +1,2 @@\n first\n-old\n+new" }]);
  assert.equal(await api.reviewHints(ctx, auth, raw, adjacent, config), undefined);
});
