import { isUtf8 } from "node:buffer";
import { execFileSync } from "node:child_process";
import type { RawFile } from "../core.ts";

export function stagedFiles(cwd: string): RawFile[] {
  return collect(cwd, ["--cached"]);
}

export function committedFiles(cwd: string, base: string, head: string) {
  if (![base, head].every((revision) => /^[a-f0-9]{40}(?:[a-f0-9]{24})?$/.test(revision)))
    throw new Error("Invalid commit range.");
  return collect(cwd, [base, head], 1000);
}

function collect(cwd: string, revisions: string[], fileLimit = 100): RawFile[] {
  const diff = (args: string[], limit = 4 * 1024 * 1024) =>
    execFileSync(
      "git",
      [
        "-c",
        "core.fsmonitor=false",
        "-c",
        "core.hooksPath=/dev/null",
        "-c",
        "diff.suppressBlankEmpty=false",
        "diff",
        ...revisions,
        "--no-relative",
        "--no-ext-diff",
        "--no-textconv",
        "--no-color",
        "--find-renames",
        ...args,
      ],
      {
        cwd,
        env: { ...process.env, GIT_OPTIONAL_LOCKS: "0", GIT_NO_LAZY_FETCH: "1" },
        stdio: "pipe",
        timeout: 10000,
        maxBuffer: limit,
      },
    );
  const names = diff(["--raw", "-z", "--"]).toString("utf8").split("\0");
  const result: RawFile[] = [];
  for (let i = 0; i < names.length && names[i]; ) {
    if (result.length >= fileLimit) throw new Error(`Review limit exceeded (${fileLimit} files).`);
    const meta = names[i++] ?? "";
    const first = names[i++] ?? "";
    const renamed = / R\d+$/.test(meta);
    const path = renamed ? (names[i++] ?? "") : first;
    const file: RawFile = renamed ? { path, previousPath: first } : { path };
    result.push(file);
    if (!path || /[�]/u.test(path + first)) {
      file.reason = "invalid path encoding";
      continue;
    }
    if (/\b(?:120000|160000)\b/.test(meta)) {
      file.reason = "symlink or submodule";
      continue;
    }
    if (meta.endsWith(" U")) {
      file.reason = "unmerged";
      continue;
    }
    try {
      const data = diff(
        ["--unified=3", "--", ...new Set([path, first].map((p) => `:(top,literal)${p}`))],
        65536,
      );
      if (!isUtf8(data)) {
        file.reason = "non-UTF8";
        continue;
      }
      const patch = data.toString("utf8");
      const start = patch.indexOf("\n@@ ");
      if (start < 0)
        file.reason = patch.includes("Binary files ") ? "binary file" : "no text changes";
      else file.patch = patch.slice(start + 1);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOBUFS") throw error;
      file.reason = "patch exceeds 64 KiB";
    }
  }
  return result;
}
