import { execFileSync } from "node:child_process";
import { loadTree, maxEntries, maxFile, maxFiles, maxTree } from "./tree.ts";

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
  if (!buildPaths && files.length > maxFiles) reasons.push("file-limit");
  if (!buildPaths && bytes > maxTree) reasons.push("tree-size");
  if (!buildPaths && files.some((e) => e.size > maxFile)) reasons.push("blob-size");
  if (!reasons.length) {
    try {
      await loadTree(async () => ({ sha, truncated: false, tree }), sha, buildPaths);
    } catch {
      reasons.push("unsupported-or-sensitive-tree");
    }
  }
  return {
    ...(buildPaths ? { materialized: buildPaths.length } : {}),
    eligible: !reasons.length,
    entries: tree.length,
    files: files.length,
    bytes,
    limits,
    reasons,
  };
}
