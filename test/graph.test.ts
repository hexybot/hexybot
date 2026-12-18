import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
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
  const cli = fileURLToPath(new URL("../src/cli.ts", import.meta.url));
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
