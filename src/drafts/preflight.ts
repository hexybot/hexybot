import { execFileSync } from "node:child_process";
import { hookTooling } from "./hooks.ts";
import { loadTree, maxEntries, maxFile, maxFiles, maxTree } from "./tree.ts";

export function selectionLimits(files: { path: string; size: number }[], buildPaths?: string[]) {
  const wanted = buildPaths && new Set(buildPaths);
  const scope = wanted ? files.filter((f) => wanted.has(f.path)) : files;
  const reasons: string[] = [];
  if (wanted && scope.length !== wanted.size) reasons.push("missing-path");
  if (scope.length > maxFiles) reasons.push("file-limit");
  if (scope.reduce((n, f) => n + f.size, 0) > maxTree) reasons.push("tree-size");
  if (scope.some((f) => f.size > maxFile)) reasons.push("blob-size");
  return reasons;
}

export async function preflight(buildPaths?: string[]) {
  const git = (...args: string[]) =>
    execFileSync("git", ["--no-lazy-fetch", "--no-replace-objects", ...args], {
      encoding: "utf8",
      maxBuffer: 8 * 1024 * 1024,
      stdio: ["ignore", "pipe", "pipe"],
    });
  const sha = git("rev-parse", "--verify", "HEAD^{tree}").trim();
  const tree = git("ls-tree", "--full-tree", "-rtlz", sha)
    .split("\0")
    .filter(Boolean)
    .map((record) => {
      const tab = record.indexOf("\t");
      const [mode, type, hash, size] = record.slice(0, tab).split(/ +/);
      if (!mode || !type || !hash || !size) throw Error("Invalid Git tree entry.");
      return {
        mode,
        type,
        sha: hash,
        size: size === "-" ? 0 : Number(size),
        path: record.slice(tab + 1),
      };
    });
  const files = tree.filter((e) => e.type !== "tree");
  const bytes = files.reduce((sum, e) => sum + e.size, 0);
  const limits = { entries: maxEntries, files: maxFiles, bytes: maxTree, blob: maxFile };
  const reasons: string[] = [];
  if (sha.length !== 40) reasons.push("unsupported-object-format");
  if (!buildPaths && tree.length > maxEntries) reasons.push("entry-limit");
  reasons.push(...selectionLimits(files, buildPaths));
  if (!reasons.length) {
    try {
      await loadTree(async () => ({ sha, truncated: false, tree }), sha, buildPaths);
    } catch {
      reasons.push("unsupported-or-sensitive-tree");
    }
  }
  const manifest = files.find(
    (f) => f.path === "package.json" && f.type === "blob" && f.mode !== "120000" && f.size <= 32768,
  );
  return {
    hookTooling: hookTooling(files, manifest ? git("cat-file", "blob", manifest.sha) : undefined),
    ...(buildPaths ? { materialized: buildPaths.length } : {}),
    eligible: !reasons.length,
    entries: tree.length,
    files: files.length,
    bytes,
    limits,
    reasons,
  };
}
