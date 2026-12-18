import { concepts } from "../concepts.ts";
import { digest, protectedPath, riskyText } from "../core.ts";
import { object, requireValue as ok } from "../github/rest.ts";
import { type File, readFiles, safePath, secretPath, shaPattern, sourceText } from "./tree.ts";

function eligible(path: string, mode: string, size: number, scope: string[]) {
  if (!scope.some((entry) => (entry.endsWith("/") ? path.startsWith(entry) : entry === path)))
    return false;
  if (mode !== "100644" && mode !== "100755") return false;
  if (
    size > 32768 ||
    protectedPath(path) ||
    secretPath(path) ||
    path.split("/").some((part) => part.startsWith("."))
  )
    return false;
  if (
    !scope.includes(path) &&
    !/[.](?:[cm]?[jt]sx?|py|rs|go|java|cs|rb|md|swift|kt|cpp|h|css)$/.test(path)
  )
    return false;
  safePath(path);
  return true;
}

export function selectContext(
  files: Map<string, File>,
  scope: string[],
  editable: Set<string>,
  query: string,
  index?: (sha: string, content: string) => string[],
) {
  const terms = new Set(
    query
      .toLowerCase()
      .match(/[a-z_][a-z_0-9]{2,}/g)
      ?.slice(0, 128),
  );
  const semantic = concepts(query).slice(0, 128).map(digest);
  const matches = [];
  for (const entry of scope) if (!entry.endsWith("/") && !editable.has(entry)) ok(files.has(entry));
  for (const file of files.values()) {
    const { path, mode, bytes } = file;
    if (editable.has(path)) continue;
    const exact = scope.includes(path);
    if (!eligible(path, mode, bytes.length, scope)) {
      ok(!exact);
      continue;
    }
    const content = sourceText(bytes);
    if (riskyText.test(content)) {
      ok(!exact);
      continue;
    }
    const tokens = new Set(content.toLowerCase().match(/[a-z_][a-z_0-9]{2,}/g));
    let score = exact ? 10000 : 0;
    for (const term of terms)
      score += path.toLowerCase().includes(term) ? 5 : tokens.has(term) ? 1 : 0;
    const related = new Set(
      index ? index(file.sha, content) : concepts(content).slice(0, 512).map(digest),
    );
    for (const term of semantic) if (related.has(term)) score += 2;
    if (score) matches.push({ path, content, score });
  }
  const selected = [];
  let remaining = 64000;
  for (const { path, content } of matches.sort(
    (a, b) => b.score - a.score || a.path.localeCompare(b.path),
  )) {
    const size = Buffer.byteLength(content);
    if (remaining < size || selected.length >= 8) {
      ok(!scope.includes(path));
      continue;
    }
    selected.push({ path, content });
    remaining -= size;
  }
  return selected;
}

export async function repositoryContext(
  read: (path: string) => Promise<Record<string, unknown>>,
  base: string,
  scope: string[],
  query: string,
  index?: (sha: string, content: string) => string[],
) {
  const result = await read(`/git/trees/${base}?recursive=1`);
  ok(result.truncated === false && Array.isArray(result.tree));
  const files = new Map<string, File>();
  let total = 0;
  for (const raw of result.tree) {
    const { path, mode, type, size, sha } = object(raw);
    if (type !== "blob") continue;
    ok(
      typeof path === "string" &&
        typeof mode === "string" &&
        typeof size === "number" &&
        Number.isSafeInteger(size) &&
        size >= 0,
    );
    if (!eligible(path, mode, size, scope)) continue;
    total += size;
    ok(
      files.size < 64 &&
        total <= 1048576 &&
        typeof sha === "string" &&
        shaPattern.test(sha) &&
        !files.has(path),
    );
    files.set(path, { path, mode, sha, bytes: Buffer.alloc(size) });
  }
  await readFiles(read, files);
  return selectContext(files, scope, new Set(), query, index);
}

// Tool requests select data from the verified tree, never from the host filesystem.
export function inspectContext(
  files: Map<string, File>,
  scope: string[],
  editable: Set<string>,
  request: Record<string, unknown>,
) {
  const [tool] = Object.keys(request);
  ok(tool && Object.keys(request).length === 1);
  const value = request[tool];
  ok(typeof value === "string" && value.length <= 240 && !riskyText.test(value));
  const approved = (file: File) =>
    !editable.has(file.path) && eligible(file.path, file.mode, file.bytes.length, scope);
  if (tool === "read") {
    const file = files.get(value);
    ok(file && approved(file));
    const content = sourceText(file.bytes);
    ok(!riskyText.test(content));
    return { path: value, content };
  }
  ok(tool === "list" || (tool === "search" && /^[\w. -]{2,100}$/.test(value)));
  const paths: string[] = [];
  for (const file of files.values()) {
    if (!approved(file)) continue;
    if (
      tool === "list"
        ? file.path.startsWith(value)
        : file.path.includes(value) || sourceText(file.bytes).includes(value)
    )
      paths.push(file.path);
    if (paths.length === 32) break;
  }
  return { paths };
}
