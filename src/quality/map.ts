import { createHash } from "node:crypto";
import { digest, snapshot } from "../core.ts";

type MapScope = { repository: string; tree: string; policy: string };
const limit = 64 * 1024;
const checksumOf = (contents: string) => createHash("sha256").update(contents).digest("hex");

function keyFor({ repository, tree, policy }: MapScope) {
  if (
    !/^[\w./-]{1,200}$/.test(repository) ||
    !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(tree) ||
    !/^[a-f0-9]{64}$/.test(policy)
  )
    throw new Error("Invalid trusted map scope");
  return digest(["hexy-path-map-v1", repository, tree, policy]);
}

export function buildRepositoryMap(scope: MapScope, paths: string[]) {
  if (paths.length > 2000) throw new Error("Too many map paths");
  const key = keyFor(scope);
  const unique = [...new Set(paths)].sort();
  for (let offset = 0; offset < unique.length; offset += 100) {
    const files = unique.slice(offset, offset + 100).map((path) => ({ path }));
    if (snapshot(files).skipped.some(({ reason }) => reason !== "no text patch")) {
      throw new Error("Repository map contains an excluded path");
    }
  }
  const contents = JSON.stringify({ key, paths: unique });
  if (Buffer.byteLength(contents) > limit) throw new Error("Repository map exceeds byte limit");
  return { key, contents, checksum: checksumOf(contents) };
}

export function restoreRepositoryMap(scope: MapScope, trustedChecksum: string, contents: string) {
  if (Buffer.byteLength(contents) > limit || checksumOf(contents) !== trustedChecksum) return;
  try {
    const value = JSON.parse(contents);
    if (
      value?.key !== keyFor(scope) ||
      !Array.isArray(value.paths) ||
      value.paths.some((path: unknown) => typeof path !== "string")
    )
      return;
    if (buildRepositoryMap(scope, value.paths).contents !== contents) return;
    return { key: value.key as string, paths: value.paths as string[] };
  } catch {
    return;
  }
}
