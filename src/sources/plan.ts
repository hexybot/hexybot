import { posix } from "node:path";
import { z } from "zod";
import { protectedPath } from "../core.ts";
import { safePath, secretPath } from "../drafts/tree.ts";
import { requireValue as ok } from "../github/rest.ts";

const areas = z
  .array(
    z.strictObject({
      root: z.string().min(2).max(180).endsWith("/"),
      checks: z
        .array(z.string().regex(/^[a-z][a-z0-9-]{0,47}$/))
        .min(1)
        .max(3),
    }),
  )
  .min(1)
  .max(32);
export function trustedAreas(input: unknown) {
  const rows = areas.parse(input);
  for (const row of rows) {
    safePath(row.root.slice(0, -1));
    ok(!rows.some((other) => row !== other && row.root.startsWith(other.root)));
  }
  return rows;
}
type Area = z.infer<typeof areas>[number];
export function areaFor(path: string, policy: Area[]) {
  if (
    protectedPath(path) ||
    secretPath(path) ||
    !/^([\w-]+\/)+[\w.-]+\.(?:[jt]sx?|py|rs|go|swift|kt)$/.test(path)
  )
    return;
  try {
    safePath(path);
  } catch {
    return;
  }
  return policy.find((area) => path.startsWith(area.root));
}
const common = new Set(
  "and are after before the its for with this that use fix should when from has have can not then only user new get set return show app bug issue test build report expected actual reproduce missing".split(
    " ",
  ),
);
function words(text: string) {
  return (
    text
      .replace(/([a-z])([A-Z])/g, "$1 $2")
      .toLowerCase()
      .match(/[a-z][a-z0-9]{2,39}/g) ?? []
  )
    .map((w) => (w.length > 4 ? w.replace(/s$/, "") : w))
    .filter((w) => !common.has(w));
}
function counts(tokens: string[]) {
  const map = new Map<string, number>();
  for (const t of tokens) map.set(t, (map.get(t) ?? 0) + 1);
  return map;
}
type Source = { path: string; content: string };
export function planDelivery(report: string, input: unknown, files: Source[]) {
  const policy = trustedAreas(input);
  ok(report.trim() && report.length <= 24000 && files.length <= 10000);
  const query = counts(words(report));
  const frequency = new Map<string, number>(),
    seen = new Set<string>();
  const rows = [];
  for (const { path, content } of files) {
    const key = path.toLowerCase();
    ok(!seen.has(key));
    seen.add(key);
    const area = areaFor(path, policy);
    if (!area) continue;
    const bytes = Buffer.byteLength(content);
    ok(bytes <= 256 * 1024);
    const hits = counts(words(content).filter((t) => query.has(t)));
    const names = new Set(words(path));
    for (const token of new Set([...hits.keys(), ...names]))
      frequency.set(token, (frequency.get(token) ?? 0) + 1);
    rows.push({ path, area, bytes, hits, names });
  }
  const ranked = rows
    .map(({ path, area, bytes, hits, names }) => {
      let score = 0;
      for (const [term, count] of query) {
        const weight = Math.log(1 + rows.length / (frequency.get(term) ?? 1)) * Math.min(3, count);
        const matches = hits.get(term) ?? 0;
        score += weight * ((names.has(term) ? 4 : 0) + matches / (matches + 1 + bytes / 16000));
      }
      return {
        path,
        score,
        area,
        size: bytes > 49152 ? "oversize" : bytes > 32768 ? "large" : "standard",
      };
    })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score || a.path.localeCompare(b.path));
  const isTest = (p: string) => /(^|\/)(__tests__|tests?)\/|[._](test|spec)\.|\/test_/i.test(p);
  const code = ranked.filter((r) => !isTest(r.path)).slice(0, 10);
  const tests = ranked.filter((r) => isTest(r.path)).slice(0, 6);
  const suggestedTests: string[] = [];
  for (const { path } of code.slice(0, 1)) {
    if (!/\.[jt]sx?$/.test(path)) continue;
    const stem = path.replace(/\.[jt]sx?$/, "");
    if (!/^[\w/-]+$/.test(stem)) continue;
    const base = stem.split("/").at(-1)?.toLowerCase();
    if (
      rows.some(
        (r) => isTest(r.path) && r.path.split("/").at(-1)?.toLowerCase().split(".")[0] === base,
      )
    )
      continue;
    const suggested = path.replace(/(\.[jt]sx?)$/, ".test$1");
    if (!seen.has(suggested.toLowerCase()) && areaFor(suggested, policy))
      suggestedTests.push(suggested);
  }
  // Follow relative imports in both directions. Never open a reference
  // from source text. Edges can only join already enrolled records.
  const modules = new Map<string, string | null>();
  for (const { path } of rows) {
    const name = path.replace(/\.[jt]sx?$/, "");
    modules.set(name, modules.has(name) ? null : path);
  }
  const edges = new Map<string, Set<string>>();
  function connect(from: string, to: string) {
    const set = edges.get(from) ?? new Set<string>();
    set.add(to);
    edges.set(from, set);
  }
  for (const { path, content } of files) {
    if (!areaFor(path, policy)) continue;
    const sibling = path.replace(/\.(?:spec|test)\.[jt]sx?$/, "");
    if (sibling !== path) {
      const target = modules.get(sibling);
      if (target) connect(target, path);
    }
    for (const match of content.matchAll(
      /\b(?:from\s*|(?:import|require)\s*\(?\s*)["'](\.{1,2}\/[\w./-]{1,240})["']/g,
    )) {
      const ref = posix.join(posix.dirname(path), String(match[1])).replace(/\.[jt]sx?$/, "");
      const target = modules.has(ref) ? modules.get(ref) : modules.get(`${ref}/index`);
      if (target && target !== path) {
        connect(path, target);
        connect(target, path);
      }
    }
  }
  const known = new Set([...code, ...tests].map((x) => x.path));
  const related: { path: string; via: string; test: boolean }[] = [];
  let frontier = code.map((x) => x.path);
  for (let depth = 0; depth < 2; depth++) {
    const neighbors = new Map<string, string[]>();
    for (const via of frontier) {
      for (const path of edges.get(via) ?? []) {
        if (!known.has(path)) neighbors.set(path, [...(neighbors.get(path) ?? []), via]);
      }
    }
    frontier = [];
    const sorted = [...neighbors].sort(
      ([a, x], [b, y]) =>
        y.length - x.length || Number(isTest(b)) - Number(isTest(a)) || a.localeCompare(b),
    );
    for (const [path, via] of sorted.slice(0, 12)) {
      known.add(path);
      related.push({ path, via: String(via[0]), test: isTest(path) });
      if (!isTest(path)) frontier.push(path);
    }
  }
  const result = ({ path, size }: { path: string; size: string }) => ({ path, size });
  return {
    mode: "proposal" as const,
    targets: code.map(result),
    related,
    tests: tests.map(result),
    suggestedTests,
    checks: [...new Set(code.flatMap((r) => r.area.checks))],
  };
}

export function selectBlobs(listing: string, areas: Area[]) {
  const selected = [];
  let total = 0,
    omitted = 0;
  for (const item of listing.split("\0")) {
    const match = /^100(?:644|755) blob ([0-9a-f]{40}(?:[0-9a-f]{24})?) +(\d+)\t(.+)$/.exec(item);
    if (!match?.[3] || !areaFor(match[3], areas)) continue;
    const bytes = Number(match[2]);
    ok(Number.isSafeInteger(bytes));
    if (bytes > 256 * 1024 || total + bytes > 64 * 1024 * 1024 || selected.length >= 10000) {
      omitted++;
      continue;
    }
    total += bytes;
    selected.push({ path: match[3], sha: match[1], bytes });
  }
  return { selected, omitted };
}
