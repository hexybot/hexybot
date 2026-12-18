import { createHash } from "node:crypto";
import { digest, riskyText } from "../core.ts";
import { object, requireValue as ok, positiveId } from "../github/rest.ts";
import { buildRepositoryMap } from "./map.ts";

const checksum = (contents: string) => createHash("sha256").update(contents).digest("hex");
const limit = 256 * 1024;
export function identifier(value: unknown): asserts value is string {
  ok(
    typeof value === "string" &&
      /^[A-Za-z_$][A-Za-z0-9_.$]{0,127}$/.test(value) &&
      !riskyText.test(value),
  );
}

export function context(input: unknown) {
  const s = object(input);
  const { repository, tree, policy, engine, parser, platform, prefix, paths } = s;
  ok(
    typeof repository === "string" &&
      typeof tree === "string" &&
      typeof policy === "string" &&
      typeof engine === "string" &&
      /^[a-f0-9]{64}$/.test(engine) &&
      typeof parser === "string" &&
      /^[a-f0-9]{64}$/.test(parser) &&
      typeof platform === "string" &&
      /^[\w.-]{1,60}$/.test(platform) &&
      typeof prefix === "string" &&
      /^[\w.-]{1,100}$/.test(prefix) &&
      prefix !== "." &&
      prefix !== ".." &&
      Array.isArray(paths) &&
      paths.every((p) => typeof p === "string"),
  );
  const inventory = buildRepositoryMap({ repository, tree, policy }, paths);
  const key = digest(["hexy-graph-v1", inventory.checksum, engine, parser, platform, prefix]);
  return { key, prefix, tree, approved: new Set<string>(paths) };
}

type SymbolRange = { path: string; name: string; start: number; end: number };
type Edge = { from: number; to: number; line: number };
function checkRange(row: SymbolRange, allowed: Set<string>) {
  identifier(row.name);
  ok(allowed.has(row.path) && positiveId(row.start) && positiveId(row.end) && row.start <= row.end);
}
function checkEdge(row: Edge, nodes: SymbolRange[]) {
  const source = nodes[row.from];
  ok(
    Number.isSafeInteger(row.from) &&
      Number.isSafeInteger(row.to) &&
      source &&
      nodes[row.to] &&
      positiveId(row.line) &&
      row.line >= source.start &&
      row.line <= source.end,
  );
}

export function buildGraph(scope: unknown, raw: unknown) {
  const { key, prefix, approved } = context(scope);
  const data = object(raw);
  ok(
    data.truncated === false &&
      Array.isArray(data.nodes) &&
      data.nodes.length === data.total_nodes &&
      data.nodes.length <= 2000 &&
      Array.isArray(data.edges) &&
      data.edges.length === data.total_edges &&
      data.edges.length <= 4000,
  );
  const indexed = data.nodes
    .map((item) => {
      const n = object(item);
      ok(
        n.repo_prefix === prefix &&
          typeof n.file_path === "string" &&
          n.file_path.startsWith(`${prefix}/`) &&
          typeof n.id === "string" &&
          n.id.startsWith(`${n.file_path}::`) &&
          n.id.length <= 1024,
      );
      identifier(n.name);
      ok(positiveId(n.start_line) && positiveId(n.end_line));
      const symbol = {
        path: n.file_path.slice(prefix.length + 1),
        name: n.name,
        start: n.start_line,
        end: n.end_line,
      };
      checkRange(symbol, approved);
      return { id: n.id, symbol };
    })
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const index = new Map(indexed.map(({ id }, i) => [id, i]));
  ok(index.size === indexed.length);
  const nodes = indexed.map((n) => n.symbol);
  const edges = data.edges
    .map((item) => {
      const e = object(item);
      ok(
        e.kind === "calls" &&
          e.tier === "ast" &&
          e.origin === "ast_resolved" &&
          typeof e.from === "string" &&
          typeof e.to === "string" &&
          positiveId(e.line),
      );
      const from = index.get(e.from),
        to = index.get(e.to);
      ok(
        from !== undefined && to !== undefined && e.file_path === `${prefix}/${nodes[from]?.path}`,
      );
      const row = { from, to, line: e.line };
      checkEdge(row, nodes);
      return row;
    })
    .sort((a, b) => a.from - b.from || a.to - b.to || a.line - b.line);
  const contents = JSON.stringify({ key, nodes, edges });
  ok(Buffer.byteLength(contents) <= limit);
  return { key, checksum: checksum(contents), contents };
}

export function readGraph(scope: unknown, contents: string) {
  ok(typeof contents === "string" && Buffer.byteLength(contents) <= limit);
  const { key, approved } = context(scope);
  const graph = object(JSON.parse(contents));
  ok(
    graph.key === key &&
      Array.isArray(graph.nodes) &&
      graph.nodes.length <= 2000 &&
      Array.isArray(graph.edges) &&
      graph.edges.length <= 4000,
  );
  const nodes = graph.nodes as SymbolRange[];
  for (const node of nodes) checkRange(node, approved);
  const edges = graph.edges as Edge[];
  for (const edge of edges) checkEdge(edge, nodes);
  return { nodes, edges };
}
export function callers(scope: unknown, trustedChecksum: string, contents: string, name: string) {
  try {
    identifier(name);
    ok(
      typeof contents === "string" &&
        Buffer.byteLength(contents) <= limit &&
        checksum(contents) === trustedChecksum,
    );
    const { nodes, edges } = readGraph(scope, contents);
    const results = [];
    for (const edge of edges) {
      const source = nodes[edge.from],
        target = nodes[edge.to];
      if (source && target?.name === name)
        results.push({
          path: source.path,
          line: edge.line,
          name: source.name,
          target: target.path,
          start: target.start,
        });
    }
    return results;
  } catch {
    return undefined;
  }
}
