import { isAbsolute, relative, resolve, sep } from "node:path";
import { addedRows, digest, type RawFile, riskyText, snapshot, unsafeChar } from "../core.ts";
import { type Finding, validateFindings } from "../findings.ts";

export { buildRepositoryMap, restoreRepositoryMap } from "./map.ts";

const chunkLimit = 2048;
const budget = 8192;
type Row = [line: number, text: string];
type Chunk = { path: string; rows: Row[] };
type Diagnostic = Finding & {
  source: "deterministic" | "generic" | "sarif";
  rule?: string;
  tool?: string;
};

type Scanner = {
  tool: string;
  status: "complete" | "failed" | "unknown" | "partial";
  offDiff: number;
  duplicates: number;
  omitted: number;
};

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

function buildContext(evidence: Map<string, Map<number, string>>, paged: boolean) {
  const continuations: { chunks: Chunk[]; bytes: number; budget: number; selected: number }[] = [];
  let page = { chunks: [] as Chunk[], bytes: 2, budget, selected: 0 };
  const context = page;
  for (const [path, rows] of evidence) {
    let chunk: Chunk | undefined;
    for (const [line, text] of rows) {
      const row: Row = [line, text];
      const rowBytes = Buffer.byteLength(JSON.stringify(row));
      const singleBytes = Buffer.byteLength(JSON.stringify({ path, rows: [] })) + rowBytes;
      if (singleBytes > chunkLimit) continue;
      if (chunk && Buffer.byteLength(JSON.stringify(chunk)) + 1 + rowBytes > chunkLimit)
        chunk = undefined;
      const delta = chunk ? rowBytes + 1 : singleBytes + Number(page.chunks.length > 0);
      if (page.bytes + delta > budget) {
        if (!paged) continue;
        page = { chunks: [], bytes: 2, budget, selected: 0 };
        continuations.push(page);
        chunk = undefined;
      }
      if (!chunk) {
        chunk = { path, rows: [] };
        page.bytes += singleBytes + Number(page.chunks.length > 0);
        page.chunks.push(chunk);
      } else page.bytes += delta;
      chunk.rows.push(row);
      page.selected++;
    }
  }
  return { context, continuations };
}
function invocationStatuses(invocations: unknown) {
  if (invocations === undefined) return [];
  return array(invocations, 10).map((invocation) => {
    const status = object(invocation).executionSuccessful;
    if (status !== undefined && typeof status !== "boolean")
      throw new Error("Invalid SARIF invocation status");
    return status;
  });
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
  const entries = array(data.runs, 10).flatMap((value) => {
    const run = object(value);
    if (invocationStatuses(run.invocations).includes(false))
      throw new Error("SARIF scanner did not complete");
    return array(run.results ?? [], 10);
  });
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

function localSarif(
  data: Record<string, unknown>,
  current: ReturnType<typeof snapshot>,
  evidence: Map<string, Map<number, string>>,
  root: string,
) {
  const findings: Diagnostic[] = [];
  const scanners: Scanner[] = [];
  const seen = new Set<string>();
  for (const value of array(data.runs, 10)) {
    const run = object(value);
    const name = object(object(run.tool).driver).name;
    if (
      typeof name !== "string" ||
      !/^[a-z0-9][a-z0-9 ._-]{0,79}$/i.test(name) ||
      riskyText.test(name)
    )
      throw new Error("Invalid SARIF tool name");
    const attempts = invocationStatuses(run.invocations);
    const scanner: Scanner = {
      tool: name,
      status:
        attempts.length && attempts.every((attempt) => attempt === true) ? "complete" : "unknown",
      offDiff: 0,
      duplicates: 0,
      omitted: 0,
    };
    scanners.push(scanner);
    if (attempts.includes(false)) {
      scanner.status = "failed";
      continue;
    }
    for (const entry of array(run.results ?? [], 1000)) {
      const result = object(entry);
      const locations = result.locations === undefined ? [] : array(result.locations, 100);
      const location = locations.length === 1 ? object(locations[0]) : undefined;
      if (!location?.physicalLocation) {
        scanner.omitted++;
        continue;
      }
      const physical = object(location.physicalLocation);
      if (physical.region === undefined) {
        scanner.omitted++;
        continue;
      }
      const artifact = object(physical.artifactLocation);
      if (
        typeof artifact.uri !== "string" ||
        artifact.uri.length > 1500 ||
        artifact.index !== undefined ||
        /[:?#]/.test(artifact.uri) ||
        (artifact.uriBaseId !== undefined &&
          !(/^semgrep(?: oss| ce)?$/i.test(name) && artifact.uriBaseId === "%SRCROOT%"))
      )
        throw new Error("Unsupported local SARIF path");
      const uri = decodeURIComponent(artifact.uri);
      const absolute = isAbsolute(uri);
      const path = absolute ? relative(root, uri).split(sep).join("/") : uri;
      if (
        !path ||
        isAbsolute(path) ||
        /[\\:]/.test(path) ||
        unsafeChar.test(path) ||
        path.split("/").some((part) => !part || part === "." || part === "..") ||
        (absolute && (artifact.uriBaseId !== undefined || resolve(root, path) !== uri))
      )
        throw new Error("SARIF path is outside the checkout or ambiguous");
      const region = object(physical.region);
      const start = Number(region.startLine);
      const end = Number(region.endLine ?? region.startLine);
      if (
        typeof region.startLine !== "number" ||
        (region.endLine !== undefined && typeof region.endLine !== "number") ||
        !Number.isSafeInteger(start) ||
        !Number.isSafeInteger(end) ||
        start < 1 ||
        end < start
      )
        throw new Error("Invalid SARIF region");
      if (end - start >= 100 || findings.length >= 10) {
        scanner.omitted++;
        continue;
      }
      const rows = evidence.get(path);
      let grounded = !!rows;
      for (let line = start; grounded && line <= end; line++) {
        grounded = rows?.has(line) === true;
      }
      if (!grounded) {
        if (current.skipped.some((file) => file.path === path)) scanner.omitted++;
        else scanner.offDiff++;
        continue;
      }
      const uriPath = path.split("/").map(encodeURIComponent).join("/");
      const normalized = {
        ...result,
        locations: [{ physicalLocation: { artifactLocation: { uri: uriPath }, region } }],
      };
      const [finding] = importDiagnostics(
        { version: "2.1.0", runs: [{ results: [normalized] }] },
        current,
        evidence,
      );
      if (!finding) continue;
      const rule = result.ruleId;
      const safeRule =
        typeof rule === "string" && /^[\w./:-]{1,160}$/.test(rule) && !riskyText.test(rule)
          ? rule
          : undefined;
      // Keep distinct ranges and rules even when they share the same line and message.
      const key = JSON.stringify([
        name,
        safeRule,
        finding,
        end,
        region.startColumn,
        region.endColumn,
      ]);
      if (seen.has(key)) {
        scanner.duplicates++;
        continue;
      }
      seen.add(key);
      findings.push({ ...finding, tool: name, ...(safeRule ? { rule: safeRule } : {}) });
    }
    if (scanner.omitted && scanner.status === "complete") scanner.status = "partial";
  }
  return { findings, scanners };
}

export async function analyze(
  files: RawFile[],
  input?: unknown,
  checkoutRoot?: string,
  paged = false,
) {
  if (new Set(files.map(({ path }) => path)).size !== files.length) {
    throw new Error("Duplicate changed file path");
  }
  const current = snapshot([...files].sort((a, b) => (a.path > b.path ? 1 : -1)));
  const evidence = new Map(current.files.map(({ path, patch }) => [path, addedRows(patch)]));
  const local =
    checkoutRoot && input !== undefined && object(input).version === "2.1.0"
      ? localSarif(object(input), current, evidence, checkoutRoot)
      : undefined;
  const findings =
    local?.findings ?? (input === undefined ? [] : importDiagnostics(input, current, evidence));
  const { context, continuations } = buildContext(evidence, paged);
  const selected = continuations.reduce((sum, page) => sum + page.selected, context.selected);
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
    ...(local ? { scanners: local.scanners } : {}),
    findings: findings
      .map((finding) => ({
        ...finding,
        fingerprint: digest([
          finding.source,
          ...(finding.tool ? [finding.tool] : []),
          finding.rule ?? finding.title,
          finding.path,
          finding.line,
          finding.evidence,
        ]),
      }))
      .sort((a, b) => (a.fingerprint > b.fingerprint ? 1 : a.fingerprint < b.fingerprint ? -1 : 0)),
    coverage: {
      complete:
        !current.skipped.length &&
        !diagnosticsOmitted &&
        selected === scannedLines &&
        (!local ||
          (local.scanners.length > 0 &&
            local.scanners.every(({ status }) => status === "complete"))),
      reviewedFiles: current.files.length,
      skipped: current.skipped,
      scannedLines,
      contextOmittedLines: scannedLines - selected,
      diagnosticsOmitted,
    },
    context,
    ...(paged ? { continuations } : {}),
  };
}
