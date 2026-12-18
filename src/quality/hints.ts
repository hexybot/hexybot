import { createHash } from "node:crypto";
import { type CallerHint, maxBytes, type RawFile, type Snapshot } from "../core.ts";
import { object, requireValue as ok } from "../github/rest.ts";
import { context, readGraph } from "./graph.ts";

// Gortex ranges describe the old side. Insertions touch a symbol only
// between two of its lines. Context around an edit never counts as a hit.
function edits(patch: string) {
  let line = 0;
  const changes = new Set<number>();
  for (const row of patch.split("\n")) {
    const header = /^@@ -(\d+)(?:,(\d+))? /.exec(row);
    if (header) line = Number(header[1]) + (header[2] === "0" ? 1 : 0);
    else if (row.startsWith("-")) changes.add(line++);
    else if (row.startsWith("+")) changes.add(line - 0.5);
    else if (row.startsWith(" ")) line++;
  }
  return [...changes].sort((a, b) => a - b);
}
function touches(lines: number[], start: number, end: number) {
  let i = 0,
    j = lines.length;
  while (i < j) {
    const m = (i + j) >>> 1;
    if ((lines[m] ?? Infinity) < start) i = m + 1;
    else j = m;
  }
  return (lines[i] ?? Infinity) <= end;
}
export async function selectHints(
  input: Snapshot,
  raw: RawFile[],
  profile: unknown,
  map: unknown,
  base: () => Promise<{ tree: string; blobs?: Map<string, string> }>,
) {
  const { scope, checksum } = object(profile);
  const { contents } = object(map);
  ok(
    typeof contents === "string" &&
      Buffer.byteLength(contents) <= 440 * 1024 &&
      createHash("sha256").update(contents).digest("hex") === checksum,
  );
  const record = object(JSON.parse(contents));
  const { tree, approved } = context(scope);
  const paths = [...approved].sort();
  const ids = record.blobs;
  ok(
    record.tree === tree &&
      Array.isArray(ids) &&
      ids.length === paths.length &&
      typeof record.graph === "string",
  );
  const { nodes, edges } = readGraph(scope, record.graph);
  const changed = new Set(raw.flatMap((f) => [f.path, f.previousPath]));
  const renamed = new Set(raw.filter((f) => f.previousPath).map((f) => f.path));
  const ranges = new Map(
    input.files.filter((f) => !renamed.has(f.path)).map((f) => [f.path, edits(f.patch)]),
  );
  const matching = nodes.map((n) => touches(ranges.get(n.path) ?? [], n.start, n.end));
  if (!matching.some(Boolean)) return;
  const current = await base();
  const valid = new Set(
    paths.filter(
      (p, i) =>
        typeof ids[i] === "string" && (tree === current.tree || current.blobs?.get(p) === ids[i]),
    ),
  );
  const hints: CallerHint[] = [];
  const seen = new Set<string>();
  for (const edge of edges) {
    const source = nodes[edge.from],
      target = nodes[edge.to];
    if (
      !source ||
      !target ||
      !matching[edge.to] ||
      changed.has(source.path) ||
      !valid.has(source.path) ||
      !valid.has(target.path)
    )
      continue;
    const hint = {
      path: target.path,
      symbol: target.name,
      caller: source.name,
      callerPath: source.path,
      line: edge.line,
    };
    const key = JSON.stringify(hint);
    if (seen.has(key)) continue;
    seen.add(key);
    if (
      Buffer.byteLength(JSON.stringify([...hints, hint])) >
      Math.min(2048, maxBytes - input.bytes - 32)
    )
      break;
    hints.push(hint);
    if (hints.length === 8) break;
  }
  return hints.length ? hints : undefined;
}
