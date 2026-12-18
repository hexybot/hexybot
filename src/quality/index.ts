import { digest, type RawFile, riskyText, snapshot, unsafeChar } from "../core.ts";
import { type Finding, validateFindings } from "../findings.ts";

export { buildRepositoryMap, restoreRepositoryMap } from "./map.ts";

const chunkLimit = 2048;
const budget = 8192;
type Row = [line: number, text: string];
type Chunk = { path: string; rows: Row[] };
type Diagnostic = Finding & { source: "deterministic" | "generic" | "sarif"; rule?: string };

const rules = [
  {
    id: "assignment-in-condition",
    pattern: /^\s*if\s*\(\s*[\w.]+\s*=(?!=|>)\s*(?:\d+|true|false|null)\s*\)/,
    title: "Condition assigns a value",
    suggestion: "Use a comparison if the condition should check the existing value.",
  },
  {
    id: "numeric-sort",
    pattern:
      /^\s*(?:return\s+|(?:const|let) \w+\s*=\s*)?\[\s*-?\d+\s*,\s*-?\d+(?:\s*,\s*-?\d+)*\s*\]\.sort\(\)\s*;?\s*$/,
    title: "Numeric array uses lexicographic sorting",
    suggestion: "Pass a numeric comparator such as (a, b) => a - b.",
  },
  {
    id: "unawaited-array-foreach",
    pattern: /^\s*await\s+[\w.]+\.forEach\(\s*async\b/,
    title: "Awaiting forEach does not wait for its callbacks",
    suggestion: "Use an awaited loop or await the promises returned by map.",
  },
  {
    id: "empty-object-comparison",
    pattern: /^\s*(?:if\s*\(\s*|return\s+)[\w.]+\s*===\s*(?:\[\]|\{\})/,
    title: "Fresh object literal cannot match by identity",
    suggestion: "Check the collection length or the expected object fields.",
  },
];

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Invalid diagnostics object");
  }
  return value as Record<string, unknown>;
}

function array(value: unknown, limit: number): unknown[] {
  if (!Array.isArray(value) || value.length > limit) throw new Error("Invalid diagnostics array");
  return value;
}

function addedRows(patch: string) {
  const rows = new Map<number, string>();
  let line = 0;
  for (const row of patch.split("\n")) {
    if (row.startsWith("@@")) line = Number(/^@@ -\d+(?:,\d+)? \+(\d+)/.exec(row)?.[1]);
    if (row.startsWith(" ")) line++;
    if (row.startsWith("+")) {
      if (rows.has(line)) throw new Error("Overlapping changed lines");
      rows.set(line++, row.slice(1).replace(/\r$/, ""));
    }
  }
  return rows;
}

function buildContext(evidence: Map<string, Map<number, string>>) {
  const chunks: Chunk[] = [];
  let bytes = 2;
  let selected = 0;
  for (const [path, rows] of evidence) {
    let chunk: Chunk = { path, rows: [] };
    for (const [line, text] of rows) {
      const row: Row = [line, text];
      let candidate: Chunk = { path, rows: [...chunk.rows, row] };
      if (Buffer.byteLength(JSON.stringify(candidate)) > chunkLimit) {
        chunk = { path, rows: [] };
        candidate = { path, rows: [row] };
      }
      const size = Buffer.byteLength(JSON.stringify(candidate));
      const delta = chunk.rows.length
        ? size - Buffer.byteLength(JSON.stringify(chunk))
        : size + Number(chunks.length > 0);
      if (size > chunkLimit || bytes + delta > budget) continue;
      if (chunk.rows.length) chunks.pop();
      chunks.push(candidate);
      chunk = candidate;
      bytes += delta;
      selected++;
    }
  }
  return { chunks, bytes, budget, selected };
}

function importDiagnostics(
  input: unknown,
  current: ReturnType<typeof snapshot>,
  evidence: Map<string, Map<number, string>>,
): Diagnostic[] {
  const data = object(input);
  if ("findings" in data) {
    return validateFindings(data, current).map((finding) => {
      if (!evidence.get(finding.path)?.get(finding.line)?.includes(finding.evidence)) {
        throw new Error("Imported evidence must quote the changed line");
      }
      return { ...finding, source: "generic" };
    });
  }

  if (data.version !== "2.1.0") throw new Error("Expected generic findings or SARIF 2.1.0");
  const entries = array(data.runs, 10).flatMap((run) => array(object(run).results ?? [], 10));
  const findings = array(entries, 10).map((entry) => {
    const result = object(entry);
    const locations = array(result.locations, 1);
    const physical = object(object(locations[0]).physicalLocation);
    const artifact = object(physical.artifactLocation);
    const region = object(physical.region);
    const level = result.level ?? "warning";
    if (level !== "error" && level !== "warning" && level !== "note" && level !== "none") {
      throw new Error("Invalid SARIF level");
    }
    if (
      typeof artifact.uri !== "string" ||
      artifact.uri.length > 1500 ||
      artifact.uriBaseId !== undefined ||
      artifact.index !== undefined ||
      /[:?#]/.test(artifact.uri)
    ) {
      throw new Error("Expected a repository-relative SARIF URI");
    }
    const path = decodeURIComponent(artifact.uri);
    const line = region.startLine;
    const rows = evidence.get(path);
    const end = region.endLine ?? line;
    if (
      typeof line !== "number" ||
      typeof end !== "number" ||
      !Number.isSafeInteger(line) ||
      !Number.isSafeInteger(end) ||
      end < line ||
      end - line >= (rows?.size ?? 0)
    ) {
      throw new Error("SARIF diagnostic must use a changed line range");
    }
    for (let anchor = line; anchor <= end; anchor++) {
      if (!rows?.has(anchor)) throw new Error("SARIF diagnostic must use a changed line range");
    }
    return {
      path,
      line,
      severity: level === "error" ? "high" : level === "warning" ? "medium" : "low",
      title: object(result.message).text,
      evidence: rows?.get(line)?.trim(),
      suggestion: "Inspect the reported diagnostic at the changed line.",
    };
  });
  return validateFindings({ findings }, current).map((finding) => ({
    ...finding,
    source: "sarif",
  }));
}

export async function analyze(files: RawFile[], input?: unknown) {
  if (new Set(files.map(({ path }) => path)).size !== files.length) {
    throw new Error("Duplicate changed file path");
  }
  const current = snapshot([...files].sort((a, b) => (a.path > b.path ? 1 : -1)));
  const evidence = new Map(current.files.map(({ path, patch }) => [path, addedRows(patch)]));
  const findings = input === undefined ? [] : importDiagnostics(input, current, evidence);
  const context = buildContext(evidence);
  let scannedLines = 0;
  let diagnosticsOmitted = 0;
  for (const [path, rows] of evidence) {
    scannedLines += rows.size;
    if (!/\.[cm]?[jt]sx?$/.test(path)) continue;
    for (const [line, raw] of rows) {
      const text = raw.trim();
      if (!text || unsafeChar.test(text) || riskyText.test(text)) continue;
      for (const rule of rules) {
        if (!rule.pattern.test(text)) continue;
        if (findings.length >= 50) {
          diagnosticsOmitted++;
          continue;
        }
        findings.push({
          path,
          line,
          severity: "medium",
          title: rule.title,
          suggestion: rule.suggestion,
          evidence: text.slice(0, 600),
          rule: rule.id,
          source: "deterministic",
        });
      }
    }
  }
  return {
    fingerprint: current.digest,
    findings: findings
      .map((finding) => ({
        ...finding,
        fingerprint: digest([
          finding.source,
          finding.rule ?? finding.title,
          finding.path,
          finding.line,
          finding.evidence,
        ]),
      }))
      .sort((a, b) => (a.fingerprint > b.fingerprint ? 1 : a.fingerprint < b.fingerprint ? -1 : 0)),
    coverage: {
      complete: !current.skipped.length && !diagnosticsOmitted && context.selected === scannedLines,
      reviewedFiles: current.files.length,
      skipped: current.skipped,
      scannedLines,
      contextOmittedLines: scannedLines - context.selected,
      diagnosticsOmitted,
    },
    context,
  };
}
