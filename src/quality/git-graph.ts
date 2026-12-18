import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { object, requireValue as ok } from "../github/rest.ts";
import { buildGraph, callers, context, identifier } from "./graph.ts";

function git(args: string[], allowEmpty = false) {
  const result = spawnSync(
    "git",
    [
      "--no-replace-objects",
      "--literal-pathspecs",
      "-c",
      "core.fsmonitor=false",
      "-c",
      "core.hooksPath=/dev/null",
      ...args,
    ],
    { encoding: "utf8", timeout: 3000, maxBuffer: 1024 * 1024 },
  );
  ok(!result.error && (result.status === 0 || (allowEmpty && result.status === 1)));
  return result.stdout;
}
const hash = (text: string) => createHash("sha256").update(text).digest("hex");
function inventory(scope: unknown) {
  const { approved, tree } = context(scope);
  ok(approved.size > 0 && !git(["rev-parse", "--show-prefix"]).trim());
  const head = git(["rev-parse", "HEAD^{tree}"]).trim();
  const paths = [...approved].sort();
  ok(!git(["status", "--porcelain=v1", "-z", "--untracked-files=normal", "--", ...paths]));
  const blobs = treeBlobs(head, approved);
  return { paths, tree, head, blobs };
}

function verifyLines(contents: string, blobs: Map<string, string>) {
  const { nodes, edges } = JSON.parse(contents) as {
    nodes: { path: string; name: string; start: number; end: number }[];
    edges: { from: number; to: number; line: number }[];
  };
  const paths = [...new Set(nodes.map((n) => n.path))];
  if (!paths.length) return;
  const result = spawnSync("git", ["--no-replace-objects", "cat-file", "--batch"], {
    input: `${paths.map((p) => blobs.get(p)).join("\n")}\n`,
    maxBuffer: 8 * 1024 * 1024,
    timeout: 3000,
  });
  ok(!result.error && result.status === 0);
  const files = new Map<string, string[]>();
  let offset = 0;
  for (const path of paths) {
    const end = result.stdout.indexOf(10, offset);
    ok(end >= offset);
    const [id, type, length] = result.stdout.toString("ascii", offset, end).split(" ");
    ok(id === blobs.get(path) && type === "blob" && length && /^\d+$/.test(length));
    offset = end + 1 + Number(length);
    ok(result.stdout[offset] === 10);
    const source = new TextDecoder("utf8", { fatal: true }).decode(
      result.stdout.subarray(end + 1, offset),
    );
    ok(!source.includes("\0"));
    files.set(path, source.split("\n"));
    offset++;
  }
  for (const node of nodes) {
    const lines = files.get(node.path);
    ok(
      lines &&
        node.end <= lines.length &&
        lines
          .slice(node.start - 1, Math.min(node.start + 4, node.end))
          .some((line) => line.includes(node.name)),
    );
  }
  for (const edge of edges) {
    const source = nodes[edge.from],
      target = nodes[edge.to];
    ok(source && target && files.get(source.path)?.[edge.line - 1]?.includes(target.name));
  }
}

export function publishGraph(scope: unknown, raw: unknown) {
  const { paths, tree, head, blobs } = inventory(scope);
  ok(tree === head && paths.length === blobs.size);
  const graph = buildGraph(scope, raw);
  verifyLines(graph.contents, blobs);
  const contents = JSON.stringify({
    tree,
    blobs: paths.map((p) => blobs.get(p)),
    graph: graph.contents,
  });
  ok(Buffer.byteLength(contents) <= 440 * 1024);
  return { key: graph.key, tree, contents, checksum: hash(contents) };
}

// Only path and line numbers leave Git. These textual matches may include
// definitions or comments and never count as resolved graph edges.
function search(head: string, paths: string[], name: string) {
  if (!paths.length) return [];
  const rows = git(
    ["grep", "--no-textconv", "-I", "-n", "-z", "-o", "-F", "-e", name, head, "--", ...paths],
    true,
  );
  const allowed = new Set(paths);
  const candidates = new Map<string, { path: string; line: number }>();
  for (const row of rows.split("\n")) {
    if (!row) continue;
    const [file, line] = row.split("\0");
    const path = file?.slice(head.length + 1);
    ok(file?.startsWith(`${head}:`) && path && allowed.has(path) && line && /^\d+$/.test(line));
    candidates.set(`${file}:${line}`, { path, line: Number(line) });
    if (candidates.size >= 100) break;
  }
  return [...candidates.values()];
}

export function lookupGraph(scope: unknown, load: () => unknown, trusted: string, name: string) {
  identifier(name);
  try {
    const { paths, head, tree, blobs } = inventory(scope);
    const fallback = (subset: string[]) => ({
      hit: false,
      mode: "search",
      matches: [],
      candidates: search(head, subset, name),
    });
    const present = paths.filter((p) => blobs.has(p));
    try {
      const { contents } = object(load());
      ok(
        typeof contents === "string" &&
          Buffer.byteLength(contents) <= 440 * 1024 &&
          hash(contents) === trusted,
      );
      const record = object(JSON.parse(contents));
      const original = record.blobs;
      ok(
        record.tree === tree &&
          Array.isArray(original) &&
          original.length === paths.length &&
          typeof record.graph === "string",
      );
      const matches = callers(scope, hash(record.graph), record.graph, name);
      ok(matches);
      const unchanged = new Set(
        paths.filter((path, i) => blobs.has(path) && blobs.get(path) === original[i]),
      );
      const exact = head === tree;
      if (exact) ok(unchanged.size === paths.length);
      const retained = matches.filter((m) => unchanged.has(m.path) && unchanged.has(m.target));
      const rescan = present.filter(
        (p) => !unchanged.has(p) || matches.some((m) => m.path === p && !unchanged.has(m.target)),
      );
      return {
        hit: exact || retained.length > 0,
        mode: exact ? "exact" : "partial",
        matches: retained,
        candidates: search(head, rescan, name),
      };
    } catch {
      return fallback(present);
    }
  } catch {
    return { hit: false, mode: "unavailable", matches: [], candidates: [] };
  }
}

export function reviewBase(scope: unknown) {
  const { approved, tree } = context(scope);
  ok(!git(["rev-parse", "--show-prefix"]).trim());
  const head = git(["rev-parse", "HEAD^{tree}"]).trim();
  if (head === tree) return { tree: head };
  return { tree: head, blobs: treeBlobs(head, approved) };
}
function treeBlobs(head: string, approved: Set<string>) {
  const blobs = new Map<string, string>();
  for (const entry of git(["ls-tree", "-r", "-z", head, "--", ...[...approved].sort()]).split(
    "\0",
  )) {
    const [, sha, path] = /^100(?:644|755) blob ([a-f0-9]{40,64})\t(.+)$/.exec(entry) ?? [];
    if (path && sha && approved.has(path)) blobs.set(path, sha);
  }
  return blobs;
}
