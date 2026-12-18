import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { riskyText } from "../core.ts";
import { object, requireValue as ok } from "../github/rest.ts";
import { sandboxOutput } from "./sandbox.ts";
import { type File, gitHash, materialize, maxFile, safePath, sourceText } from "./tree.ts";
export type Solver = { command: string[]; locks: string[] };
export function isLock(path: string) {
  return /(?:^|\/)(?:package-lock\.json|npm-shrinkwrap\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lock|Cargo\.lock|go\.sum|poetry\.lock|uv\.lock|Pipfile\.lock|composer\.lock|Gemfile\.lock|packages\.lock\.json|gradle\.lockfile)$/.test(
    path,
  );
}
export function lockChanges(
  files: Map<string, File>,
  locks: string[],
  output: string,
  token: string,
) {
  const result = object(JSON.parse(output)),
    candidate = new Map(files);
  ok(
    Object.keys(result).length === locks.length &&
      new Set(locks).size === locks.length &&
      locks.length > 0,
  );
  for (const path of locks) {
    safePath(path);
    const previous = files.get(path),
      data = result[path];
    ok(
      isLock(path) && previous?.mode === "100644" && !previous.excluded && typeof data === "string",
    );
    const bytes = Buffer.from(data, "base64");
    ok(bytes.length && bytes.length <= maxFile && bytes.toString("base64") === data);
    const text = sourceText(bytes);
    ok(text.trim() && !riskyText.test(text) && !(token.length >= 8 && text.includes(token)));
    candidate.set(path, { ...previous, bytes, sha: gitHash("blob", bytes) });
  }
  return candidate;
}
export async function solve(
  files: Map<string, File>,
  solver: Solver,
  image: string,
  signal: AbortSignal,
  token: string,
) {
  const dir = await mkdtemp(join(await realpath(tmpdir()), "hexy-solve-"));
  try {
    const root = join(dir, "input");
    await materialize(root, files.values());
    const output = await sandboxOutput(root, image, solver.command, signal);
    return lockChanges(files, solver.locks, output, token);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
