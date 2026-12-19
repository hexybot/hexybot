import { isUtf8 } from "node:buffer";
import { execFileSync, spawnSync } from "node:child_process";
import { unsafeChar } from "../core.ts";
import { requireValue as ok } from "../github/rest.ts";
import { inspector, kind, type Policy, parseConfig, today } from "./index.ts";

const env = {
  ...process.env,
  GIT_OPTIONAL_LOCKS: "0",
  GIT_NO_LAZY_FETCH: "1",
  GIT_NO_REPLACE_OBJECTS: "1",
};
function git(args: string[], input?: string) {
  return execFileSync("git", args, {
    input,
    env,
    stdio: "pipe",
    timeout: 15000,
    maxBuffer: 24 * 1024 * 1024,
  });
}
export function checkoutRoot() {
  return git(["rev-parse", "--show-toplevel"]).toString().replace(/\n$/, "");
}
export function commit(value?: string) {
  ok(value === undefined || /^[a-f0-9]{40}(?:[a-f0-9]{24})?$/.test(value));
  const result = spawnSync(
    "git",
    ["rev-parse", "--verify", "--quiet", (value ?? "HEAD") + "^{commit}"],
    { env, timeout: 5000, encoding: "utf8" },
  );
  if (value === undefined && result.status === 1) return;
  const id = result.stdout?.trim();
  ok(result.status === 0 && /^[a-f0-9]{40}(?:[a-f0-9]{24})?$/.test(id) && (!value || value === id));
  return id;
}
// The trusted status runner fetches the immutable object selected by the live
// API when a ref has moved beyond its shallow checkout.
export function ensureAuditCommit(sha: string) {
  ok(/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/.test(sha));
  const present = spawnSync("git", ["cat-file", "-e", sha + "^{commit}"], {
    env,
    stdio: "ignore",
    timeout: 5000,
  });
  if (present.status !== 0)
    git(["-c", "fetch.recurseSubmodules=false", "fetch", "--no-tags", "--depth=1", "origin", sha]);
  ok(commit(sha));
}
function entries(sha: string, path?: string) {
  return git(["ls-tree", "-rlz", "--full-tree", sha, "--", ...(path ? [path] : [])])
    .toString()
    .split("\0")
    .filter(Boolean)
    .map((line) => {
      const m = /^(\d+) (?:blob|commit) ([a-f0-9]+) +(-|\d+)\t([\s\S]+)$/.exec(line);
      ok(m?.[1] && m[2] && m[3] && m[4]);
      return {
        regular: ["100644", "100755"].includes(m[1]),
        id: m[2],
        size: Number(m[3]),
        path: m[4],
      };
    });
}
export function localPolicy(sha = commit()) {
  if (!sha) return;
  const directory = git(["ls-tree", "-z", "--full-tree", sha, "--", ".hexybot"]).toString();
  if (!directory) return;
  ok(/^040000 tree [a-f0-9]+\t\.hexybot\0$/.test(directory));
  const [file] = entries(sha, ".hexybot/config.json");
  if (!file) return;
  ok(file.regular && file.size <= 32768);
  return parseConfig(git(["cat-file", "blob", file.id]));
}
function* rows(text: string): Generator<[number, string]> {
  let line = 0;
  for (const value of text.split("\n")) yield [++line, value];
}
// Read immutable blobs in one bounded batch. No checkout, filters or hooks.
export type ObserveBlob = (path: string, oid: string, text: string) => void;
export function scan(policy: Policy, sha: string, date = today(), observe?: ObserveBlob) {
  const audit = inspector(policy, date);
  let total = 0;
  const files: ReturnType<typeof entries> = [];
  let tree: ReturnType<typeof entries>;
  try {
    tree = entries(sha);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOBUFS") throw error;
    audit.skip("tree listing limit");
    return { ...audit.report(), commit: sha, treeEntries: null };
  }
  for (const f of tree) {
    if (!kind(policy, f.path)) continue;
    if (!f.regular) {
      audit.skip("non-regular file");
      continue;
    }
    if (f.size > 512 * 1024) {
      audit.skip("large blob");
      continue;
    }
    if (files.length >= 5000 || total + f.size > 20 * 1024 * 1024) {
      audit.skip("tree limit");
      continue;
    }
    files.push(f);
    total += f.size;
  }
  if (files.length) {
    const batch = git(["cat-file", "--batch"], files.map((f) => f.id + "\n").join(""));
    let offset = 0;
    for (const file of files) {
      const end = batch.indexOf(10, offset);
      ok(end >= offset && batch.toString("ascii", offset, end) === file.id + " blob " + file.size);
      offset = end + 1;
      const bytes = batch.subarray(offset, offset + file.size);
      offset += file.size;
      ok(batch[offset++] === 10);
      if (!isUtf8(bytes)) {
        audit.skip("non-UTF8");
        continue;
      }
      const text = bytes.toString();
      if (unsafeChar.test(text.replace(/[\r\n\t]/g, ""))) {
        audit.skip("binary or unsafe");
        continue;
      }
      observe?.(file.path, file.id, text);
      audit.file(file.path, rows(text));
    }
    ok(offset === batch.length);
  }
  return { ...audit.report(), commit: sha, treeEntries: tree.length };
}
export type Scan = ReturnType<typeof scan>;
