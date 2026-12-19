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

function passages(content: string, terms: Set<string>) {
  const lines = content.split("\n");
  const seen = new Set<string>();
  const chunks = [];
  for (let i = 0; i < lines.length; i += 16) {
    const chunk = lines.slice(i, i + 16).join("\n");
    if (!chunk.trim() || seen.has(chunk)) continue;
    seen.add(chunk);
    const words = new Set(chunk.toLowerCase().match(/[a-z_][a-z_0-9]{2,}/g));
    const score = [...terms].filter((t) => words.has(t)).length;
    chunks.push({
      i,
      score,
      text: "[lines " + (i + 1) + "-" + Math.min(i + 16, lines.length) + "]\n" + chunk,
    });
  }
  return chunks
    .sort((a, b) => b.score - a.score)
    .slice(0, 4)
    .sort((a, b) => a.i - b.i)
    .map((c) => c.text)
    .join("\n")
    .slice(0, 4096);
}

export function architecture(head: string, files: { path: string; content: string }[]) {
  const modules = files.map(({ path, content }) => {
    const names = content.matchAll(
      /^(?:export\s+(?:default\s+)?)?(?:async\s+)?(?:class|function|interface|type|def|fn|struct|func)\s+(\w{1,80})\b/gm,
    );
    return { path, symbols: [...new Set(Array.from(names, (m) => m[1]))].slice(0, 8) };
  });
  return { head, modules };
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
  const documents: { path: string; content: string; related: Set<string>; score: number }[] = [];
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
    if (index) documents.push({ path, content, related, score });
  }
  // Expand matched documents once by cosine similarity over uncommon concepts.
  if (index && documents.length >= 3) {
    const frequency = new Map<string, number>();
    for (const doc of documents)
      for (const word of doc.related) frequency.set(word, (frequency.get(word) ?? 0) + 1);
    for (const doc of documents)
      for (const word of doc.related)
        if ((frequency.get(word) ?? 0) > Math.max(2, documents.length / 2))
          doc.related.delete(word);
    const seeds = documents
      .filter((d) => d.score > 0 && d.score < 10000)
      .sort((a, b) => b.score - a.score)
      .slice(0, 3);
    for (const doc of documents) {
      if (doc.score || !doc.related.size) continue;
      let best = 0;
      for (const seed of seeds) {
        let common = 0;
        for (const word of doc.related) if (seed.related.has(word)) common++;
        if (common >= 2)
          best = Math.max(best, common / Math.sqrt(seed.related.size * doc.related.size));
      }
      if (best >= 0.3) matches.push({ path: doc.path, content: doc.content, score: best * 0.9 });
    }
  }
  const selected = [];
  let remaining = 64000;
  for (const { path, content: raw } of matches.sort(
    (a, b) => b.score - a.score || a.path.localeCompare(b.path),
  )) {
    const content =
      index && !scope.includes(path) && raw.length > 4096 ? passages(raw, terms) : raw;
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

  const approved = (file: File) =>
    !editable.has(file.path) && eligible(file.path, file.mode, file.bytes.length, scope);
  if (tool === "read") {
    const range = typeof value === "string" ? undefined : object(value);
    const path = range ? range.path : value;
    ok(typeof path === "string" && path.length <= 240 && !riskyText.test(path));
    const file = files.get(path);
    ok(file && approved(file));
    const content = sourceText(file.bytes);
    ok(!riskyText.test(content));
    if (!range) return { path, content };
    const { start, lines } = range;
    ok(
      Object.keys(range).length === 3 &&
        typeof start === "number" &&
        Number.isSafeInteger(start) &&
        start >= 1 &&
        typeof lines === "number" &&
        Number.isSafeInteger(lines) &&
        lines >= 1 &&
        lines <= 120,
    );
    const source = content.match(/[^\n]*\n|[^\n]+$/g) ?? [];
    ok(start <= source.length);
    return {
      path,
      blob: file.sha,
      start,
      content: source.slice(start - 1, start - 1 + lines).join(""),
    };
  }
  ok(typeof value === "string" && value.length <= 240 && !riskyText.test(value));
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
