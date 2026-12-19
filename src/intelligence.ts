import { execFileSync } from "node:child_process";
import { basename } from "node:path";
import { protectedPath } from "./core.ts";
import { safePath, secretPath, shaPattern } from "./drafts/tree.ts";
import { object, requireValue as ok } from "./github/rest.ts";

function paths(input: unknown, limit: number) {
  ok(Array.isArray(input) && input.length > 0 && input.length <= limit);
  const result = new Set<string>();
  for (const p of input) {
    safePath(p);
    ok(
      !protectedPath(p) &&
        !secretPath(p) &&
        !p.split("/").some((s) => s.startsWith(".")) &&
        !result.has(p),
    );
    result.add(p);
  }
  return result;
}
const testPath = /(?:^|\/)(?:__tests__|tests?|spec)\/|(?:^|[._/-])(?:test|spec)[._-]/i;
const words = (p: string) =>
  basename(p)
    .replace(/\.[^.]+$/, "")
    .replace(/[.-](test|spec)$/, "")
    .toLowerCase()
    .split(/[._-]/);

// Only names from a trusted allowlist may reach the report. Never inspect blobs or subjects.
export function intelligence(cwd: string, input: unknown) {
  const config = object(input);
  const head = config.head;
  ok(typeof head === "string" && shaPattern.test(head));
  const scope = paths(config.paths, 256),
    targets = paths(config.targets, 16);
  const git = (...args: string[]) =>
    execFileSync("git", ["--no-replace-objects", "--literal-pathspecs", ...args], {
      cwd,
      encoding: "utf8",
      timeout: 15000,
      maxBuffer: 8 * 1024 * 1024,
    });
  ok(
    git("rev-parse", "--show-prefix").trim() === "" &&
      git("rev-parse", "--verify", head + "^{commit}").trim() === head,
  );
  const current = new Set(
    git("ls-tree", "-r", head, "--", ...scope)
      .split("\n")
      .filter((l) => /^100(644|755) blob /.test(l))
      .map((l) => l.split("\t")[1]),
  );
  for (const p of scope) ok(current.has(p));
  for (const p of targets) ok(scope.has(p) && !testPath.test(p));
  const log = git(
    "log",
    "--first-parent",
    "--diff-merges=first-parent",
    "--max-count=200",
    "--format=@%H",
    "--name-status",
    "--no-renames",
    "--no-ext-diff",
    "--no-textconv",
    head,
  );
  const history = log.split(/^@/m).slice(1).reverse();
  const frequency = new Map<string, number>(),
    pairs = new Map<string, number>(),
    seen = new Set<string>();
  const replay = { trials: 0, baselineHits: 0, learnedHits: 0 };
  function rank(source: Set<string>, pool: Set<string>, tests: boolean, learned = true) {
    const names = new Set([...source].flatMap(words));
    return [...pool]
      .filter((p) => !source.has(p) && testPath.test(p) === tests)
      .map((path) => {
        const changes = frequency.get(path) ?? 0;
        let association = 0,
          together = 0;
        for (const s of source) {
          const n = pairs.get(s + "\t" + path) ?? 0;
          together = Math.max(together, n);
          association = Math.max(
            association,
            n / Math.sqrt((frequency.get(s) || 1) * (changes || 1)),
          );
        }
        const matches = words(path).filter((w) => w && names.has(w)).length;
        return { path, changes, together, matches, association };
      })
      .sort(
        (a, b) =>
          b.matches - a.matches ||
          (learned ? b.association - a.association : 0) ||
          b.changes - a.changes ||
          a.path.localeCompare(b.path),
      )
      .slice(0, 3);
  }
  for (const commit of history) {
    const changed = new Set<string>(),
      removed = new Set<string>();
    for (const line of commit.split("\n")) {
      const [status, p] = line.split("\t");
      if (!p || !scope.has(p)) continue;
      if (status === "D") removed.add(p);
      else if (status === "A" || status === "M") changed.add(p);
    }
    const source = new Set([...changed].filter((p) => !testPath.test(p)));
    if (source.size && [...changed].some((p) => seen.has(p) && testPath.test(p))) {
      replay.trials++;
      for (const learned of [false, true]) {
        if (rank(source, seen, true, learned).some((r) => changed.has(r.path)))
          replay[learned ? "learnedHits" : "baselineHits"]++;
      }
    }
    for (const p of removed) seen.delete(p);
    for (const p of changed) {
      seen.add(p);
      frequency.set(p, (frequency.get(p) ?? 0) + 1);
      for (const s of source) {
        const key = s + "\t" + p;
        pairs.set(key, (pairs.get(key) ?? 0) + 1);
      }
    }
  }
  const supported = (r: { matches: number; together: number }) => r.matches > 0 || r.together > 0;
  return {
    head,
    commits: history.length,
    replay,
    tests: rank(targets, scope, true).filter(supported),
    related: rank(targets, scope, false).filter(supported),
    hotspots: [...frequency]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 10)
      .map(([path, changes]) => ({ path, changes })),
  };
}
