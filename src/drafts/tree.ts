import { createHash } from "node:crypto";
import { chmod, mkdir, symlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { object, requireValue } from "../github/rest.ts";

export type File = { excluded?: true; path: string; mode: string; sha: string; bytes: Buffer };
export const shaPattern = /^(?:[a-f0-9]{40}|[a-f0-9]{64})(?![\s\S])/;
export const maxEntries = 4096;
export const maxFiles = 2048;
export const maxFile = 2 * 1024 * 1024;
export const maxTree = 32 * 1024 * 1024;
const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

export function gitHash(
  type: "blob" | "tree",
  bytes: Buffer,
  algorithm: "sha1" | "sha256" = "sha1",
): string {
  return createHash(algorithm).update(`${type} ${bytes.length}\0`).update(bytes).digest("hex");
}

export function safePath(path: unknown): asserts path is string {
  requireValue(typeof path === "string" && path.length <= 240);
  const parts = path.split("/");
  requireValue(
    parts.length <= 16 &&
      parts.every(
        (part) =>
          /^[\w.-]{1,100}(?![\s\S])/.test(part) &&
          !part.endsWith(".") &&
          part.toLowerCase() !== ".git" &&
          !/^(con|aux|nul|prn|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part),
      ),
  );
}

export function secretPath(path: string): boolean {
  return path
    .split("/")
    .some((part) =>
      /^(?:\.env(?:\.|$)|\.npmrc$|\.netrc$|\.ssh$|\.aws$|\.docker$|id_(?:rsa|ed25519|ecdsa)$|secrets?(?:\.|$)|credentials?(?:\.|$))|\.(?:pem|key|p12|pfx)$/i.test(
        part,
      ),
    );
}

export function treeHash(files: Iterable<File>, algorithm?: "sha1" | "sha256"): string {
  let inferred: "sha1" | "sha256" | undefined = algorithm;
  const dirs = new Map<string, { name: string; mode: string; sha: string }[]>([[".", []]]);
  for (const file of files) {
    const fileAlg: "sha1" | "sha256" = file.sha.length === 64 ? "sha256" : "sha1";
    if (inferred === undefined) inferred = fileAlg;
    else requireValue(inferred === fileAlg);
    let dir = dirname(file.path);
    if (!dirs.has(dir)) dirs.set(dir, []);
    dirs.get(dir)?.push({
      name: file.path.slice(file.path.lastIndexOf("/") + 1),
      mode: file.mode,
      sha: file.sha,
    });
    while (dir !== ".") {
      dir = dirname(dir);
      if (!dirs.has(dir)) dirs.set(dir, []);
    }
  }
  const hashAlgorithm = inferred ?? "sha1";
  for (const dir of [...dirs.keys()].sort((a, b) => b.length - a.length)) {
    const entries = dirs.get(dir) ?? [];
    const sortName = (entry: (typeof entries)[number]) =>
      entry.mode === "40000" ? `${entry.name}/` : entry.name;
    entries.sort((a, b) => Buffer.compare(Buffer.from(sortName(a)), Buffer.from(sortName(b))));
    const sha = gitHash(
      "tree",
      Buffer.concat(
        entries.flatMap(({ name, mode, sha }) => [
          Buffer.from(`${mode} ${name}\0`),
          Buffer.from(sha, "hex"),
        ]),
      ),
      hashAlgorithm,
    );
    if (dir === ".") return sha;
    dirs.get(dirname(dir))?.push({ name: dir.slice(dir.lastIndexOf("/") + 1), mode: "40000", sha });
  }
  throw new Error("Missing root tree.");
}

export async function loadTree(
  get: (path: string) => Promise<unknown>,
  sha: string,
  buildPaths?: string[],
) {
  const response = object(await get(`/git/trees/${sha}?recursive=1`));
  requireValue(
    response.sha === sha && response.truncated === false && Array.isArray(response.tree),
  );
  const selected = buildPaths && new Set(buildPaths);
  if (selected) {
    requireValue(
      Array.isArray(buildPaths) &&
        selected.size > 0 &&
        selected.size <= maxFiles &&
        selected.size === buildPaths.length,
    );
    for (const path of selected) {
      safePath(path);
      requireValue(!secretPath(path));
    }
  }
  requireValue(response.tree.length <= (selected ? 50000 : maxEntries));
  const seen = new Map<string, string>();
  const files = new Map<string, File>();
  let size = 0;
  for (const raw of response.tree) {
    const { path, mode, type, sha: entrySha, size: bytes } = object(raw);
    requireValue(
      typeof path === "string" &&
        path.length <= 1024 &&
        !path.includes("\0") &&
        !path.includes("\\") &&
        path.split("/").every((p) => p && p !== "." && p !== ".." && p.toLowerCase() !== ".git"),
    );
    if (!selected) {
      safePath(path);
      requireValue(!secretPath(path));
    }
    requireValue(!seen.has(path.toLowerCase()));
    requireValue(typeof entrySha === "string" && shaPattern.test(entrySha));
    requireValue(typeof mode === "string");
    seen.set(path.toLowerCase(), mode);
    if (mode === "040000" && type === "tree") continue;
    requireValue(type === "blob" && (mode === "100644" || mode === "100755" || mode === "120000"));
    if (selected && !selected.has(path)) {
      files.set(path, { path, mode, sha: entrySha, bytes: Buffer.alloc(0), excluded: true });
      continue;
    }
    requireValue(
      typeof bytes === "number" && Number.isInteger(bytes) && bytes >= 0 && bytes <= maxFile,
    );
    size += bytes;
    requireValue(size <= maxTree && (selected || files.size < maxFiles));
    files.set(path, { path, mode, sha: entrySha, bytes: Buffer.alloc(bytes) });
  }
  for (const path of seen.keys()) {
    const dir = dirname(path);
    requireValue(dir === "." || seen.get(dir) === "040000");
  }
  if (selected) for (const path of selected) requireValue(files.has(path));
  requireValue(treeHash(files.values(), sha.length === 64 ? "sha256" : "sha1") === sha);
  return files;
}

export async function readFiles(get: (path: string) => Promise<unknown>, files: Map<string, File>) {
  const blobs = new Map<string, Buffer>();
  for (const file of files.values()) {
    if (file.excluded) continue;
    const saved = blobs.get(file.sha);
    if (saved) {
      requireValue(saved.length === file.bytes.length);
      file.bytes = saved;
      continue;
    }
    const { content, encoding, sha } = object(await get(`/git/blobs/${file.sha}`));
    requireValue(encoding === "base64" && sha === file.sha && typeof content === "string");
    const compact = content.replaceAll("\n", "");
    const bytes = Buffer.from(compact, "base64");
    requireValue(bytes.toString("base64") === compact && bytes.length === file.bytes.length);
    requireValue(gitHash("blob", bytes, file.sha.length === 64 ? "sha256" : "sha1") === file.sha);
    file.bytes = bytes;
    blobs.set(file.sha, bytes);
  }
  for (const file of files.values()) {
    if (file.excluded || file.mode !== "120000") continue;
    const target = sourceText(file.bytes);
    safePath(target);
    requireValue(!target.includes("/"));
    const sibling = files.get(join(dirname(file.path), target));
    requireValue(sibling && !sibling.excluded && sibling.mode !== "120000");
  }
}

export function sourceText(bytes: Buffer): string {
  const text = decoder.decode(bytes);
  requireValue(!text.includes("\0"));
  return text;
}

export async function materialize(root: string, files: Iterable<File>) {
  await mkdir(root, { mode: 0o755 });
  await chmod(root, 0o755);
  for (const file of files) {
    if (file.excluded) continue;
    safePath(file.path);
    const path = join(root, file.path);
    await mkdir(dirname(path), { recursive: true, mode: 0o755 });
    for (let dir = dirname(path); dir !== root; dir = dirname(dir)) await chmod(dir, 0o755);
    if (file.mode === "120000") {
      await symlink(sourceText(file.bytes), path);
      continue;
    }
    await writeFile(path, file.bytes, { flag: "wx", mode: file.mode === "100755" ? 0o755 : 0o644 });
    await chmod(path, file.mode === "100755" ? 0o755 : 0o644);
  }
}
