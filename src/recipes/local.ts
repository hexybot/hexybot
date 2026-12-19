import { execFileSync } from "node:child_process";
import { protectedPath, riskyText } from "../core.ts";
import { committedFiles } from "../local/staged.ts";

export function localChanges(cwd: string, base: string, head: string, includeDocs = true) {
  const partial = new Set<string>();
  const added = new Set<string>();
  const changes = committedFiles(cwd, base, head).flatMap((file) => {
    if (
      !file.patch ||
      protectedPath(file.path) ||
      (file.previousPath && protectedPath(file.previousPath)) ||
      riskyText.test(file.patch)
    ) {
      partial.add("changes");
      return [];
    }
    const removed = new Set<string>();
    for (const line of file.patch.split("\n")) {
      const match =
        /^([+-])\s*(?:export\s+)?(?:default\s+)?(?:pub\s+)?(?:async\s+)?(?:function|class|interface|type|const|def|fn|func|struct)\s+([a-zA-Z_]\w{2,79})\b/.exec(
          line,
        );
      if (match?.[2]) (match[1] === "-" ? removed : added).add(match[2]);
    }
    return [{ path: file.path, removed: [...removed] }];
  });
  for (const file of changes) file.removed = file.removed.filter((name) => !added.has(name));
  const docs: { path: string; text: string }[] = [];
  if (includeDocs) {
    const git = (args: string[]) =>
      execFileSync("git", args, {
        cwd,
        encoding: "utf8",
        maxBuffer: 1000000,
        timeout: 5000,
        stdio: "pipe",
        env: { ...process.env, GIT_NO_LAZY_FETCH: "1", GIT_OPTIONAL_LOCKS: "0" },
      });
    const tree = git(["ls-tree", "-rz", head, "--", "README.md", "docs/"]);
    let bytes = 0;
    for (const entry of tree.split("\0")) {
      const match = /^100(?:644|755) blob ([a-f0-9]+)\t(.+\.md)$/i.exec(entry);
      if (!match?.[1] || !match[2]) continue;
      if (protectedPath(match[2])) {
        partial.add("docs");
        continue;
      }
      if (docs.length >= 50) {
        partial.add("docs");
        break;
      }
      const text = git(["cat-file", "blob", match[1]]);
      bytes += Buffer.byteLength(text);
      if (bytes > 750000) {
        partial.add("docs");
        break;
      }
      if (riskyText.test(text) || text.length > 200000) {
        partial.add("docs");
        continue;
      }
      docs.push({ path: match[2], text });
    }
  }
  return { changes, docs, partial: [...partial] };
}
