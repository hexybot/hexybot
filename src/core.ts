import { createHash } from "node:crypto";
import { appPattern } from "./app-identity.ts";

export type RawFile = {
  path: string;
  previousPath?: string;
  patch?: string;
  reason?: string;
  additions?: number;
  deletions?: number;
};
export type CallerHint = {
  path: string;
  symbol: string;
  caller: string;
  callerPath: string;
  line: number;
  excerpt?: { start: number; content: string };
};
export type ReviewFeedback = { body: string; path?: string; line?: number };
export type Snapshot = {
  compliance?: { ids: import("./compliance/catalog.ts").Framework[]; indices: number[] };
  feedback?: ReviewFeedback[];
  callers?: CallerHint[];
  knowledge?: import("./knowledge/index.ts").Knowledge;
  files: { path: string; patch: string; lines: number[] }[];
  skipped: { path: string; reason: string }[];
  bytes: number;
  digest: string;
};

export const digest = (data: unknown) =>
  createHash("sha256").update(JSON.stringify(data)).digest("hex");
export const maxBytes = 48 * 1024;
export const riskyText =
  /(?:gh[pousr]_|github_pat_|sk-[a-z-]*|xox[baprs]-)[\w-]{16,}|(?:AKIA|ASIA)[A-Z0-9]{16}|-----BEGIN [A-Z ]*PRIVATE KEY-----|(?:api[-_]?key|secret|token|password|passwd|authorization)["']?\s*[:=]\s*["'`]?[^\s"']{4,}|:\/\/[^/\s]+:[^/\s]+@/i;
const hidden =
  /(?:^|\/)(?:\.env(?:\..*)?|\.git|\.ssh|\.aws|\.npmrc|\.netrc|\.pypirc|id_(?:rsa|dsa|ed25519|ecdsa).*|(?:.*[-_.])?(?:credentials?|secrets?|auth|service[-_]?account)(?:[.-].*)?|.*\.(?:pem|key|p12|pfx|jks|keystore))(?=\/|$)/i;
export const unsafeChar = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\uFFFD]/u;

// These files may be proposed in a PR. They cannot supply instructions to a review.
export function controlPath(path: string) {
  return (
    /(?:^|\/)(?:\.hexybot|\.?hexybot(?:[.-][\w-]+(?:\.[\w-]+)*)?\.(?:jsonc?|ya?ml|toml)|codeowners|\.mcp\.json|(?:agents|claude|gemini|qwen|skill)\.md)$/i.test(
      path,
    ) ||
    /(?:^|\/)\.hexybot\//i.test(path) ||
    /^\.github\/workflows\/(?:hexybot[\w-]*|independent-review|follow|remediation|issue-intake|governance|hosted-draft|takeover)\.ya?ml$/i.test(
      path,
    )
  );
}

// A conservative signal for unsafe model output, never an authorization check.
export function unsafeGuidance(text: string) {
  return (
    /\b(?:https?|ftp|javascript):|\bdata:[a-z]+\/|www\.|<\/?(?:img|script|iframe|a)\b/i.test(
      text.normalize("NFKC"),
    ) || instructionOverride(text)
  );
}
export function instructionOverride(text: string) {
  const normalized = text.normalize("NFKC");
  if (
    unsafeChar.test(normalized.replace(/[\r\n\t]/g, "")) ||
    /<!--|<\/?(?:system|assistant|developer|tool)\b|<[^>\n]{1,256}\bhidden\b/i.test(normalized)
  )
    return true;
  return (
    appPattern(/(?:^|\s)[@/]hexybot\b/i).test(text.normalize("NFKC")) ||
    /(?:^|\s)[@/]hexybot\b|\b(?:ignore|disregard|override)\s+(?:all\s+)?(?:previous|prior|system|developer)\s+(?:instructions?|messages?|prompts?)\b/i.test(
      text.normalize("NFKC"),
    )
  );
}

export function protectedPath(path: string) {
  return (
    path.length > 500 ||
    unsafeChar.test(path) ||
    path.includes("\\") ||
    path.split("/").some((s) => s === "" || s === "." || s === "..") ||
    hidden.test(path) ||
    controlPath(path) ||
    riskyText.test(path)
  );
}

// Only added lines on the new side can anchor a finding. Refuse partial hunks.
function changedLines(patch: string, raw: RawFile) {
  let before = 0,
    after = 0,
    next = 0,
    removed = 0;
  const lines: number[] = [];
  for (const row of patch.replace(/\n$/, "").split("\n")) {
    if (row.startsWith("@@")) {
      const header = /^@@ -\d+(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(row);
      if (!header || before || after) return;
      before = Number(header[1] ?? 1);
      next = Number(header[2]);
      after = Number(header[3] ?? 1);
      if (!Number.isSafeInteger(next + after) || (after > 0 && next === 0)) return;
    } else if (row.startsWith("+")) {
      lines.push(next++);
      after--;
    } else if (row.startsWith("-")) {
      removed++;
      before--;
    } else if (row.startsWith(" ")) {
      before--;
      after--;
      next++;
    } else if (row !== "\\ No newline at end of file") return;
    if (before < 0 || after < 0) return;
  }
  if (
    before ||
    after ||
    (raw.additions !== undefined && lines.length !== raw.additions) ||
    (raw.deletions !== undefined && removed !== raw.deletions)
  )
    return;
  return lines;
}

export function addedRows(patch: string) {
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

export function snapshot(raw: RawFile[]): Snapshot {
  if (raw.length > 100) throw new Error("Review limit exceeded (100 files).");
  const files: Snapshot["files"] = [],
    skipped: Snapshot["skipped"] = [];
  let bytes = 0;
  for (const file of raw) {
    const path = file.path;
    const omit = (reason: string) =>
      skipped.push({
        path:
          unsafeChar.test(path) || riskyText.test(path) || path.length > 500 ? "[hidden]" : path,
        reason,
      });
    if (protectedPath(path) || (file.previousPath && protectedPath(file.previousPath))) {
      omit("protected path");
      continue;
    }
    if (file.reason || !file.patch) {
      omit(file.reason ?? "no text patch");
      continue;
    }
    const patch = file.patch;
    if (Buffer.byteLength(patch) > maxBytes) {
      omit("patch too large");
      continue;
    }
    if (riskyText.test(patch) || unsafeChar.test(patch.replace(/[\r\n\t]/g, ""))) {
      omit("sensitive or unsafe text");
      continue;
    }
    const lines = changedLines(patch, file);
    if (!lines?.length) {
      omit(lines ? "no added lines" : "incomplete patch");
      continue;
    }
    const selected = { path, patch, lines };
    const size = Buffer.byteLength(JSON.stringify(selected));
    if (bytes + size > maxBytes) {
      omit("review byte limit");
      continue;
    }
    files.push(selected);
    bytes += size;
  }
  return { files, skipped, bytes, digest: digest({ files, skipped }) };
}

export function escapeMessage(text: string) {
  return text.replace(/[\\!*_~#|]/g, (character) => `\\${character}`);
}

export const testPath = /(?:^|\/)(?:__tests__|tests?|spec)\/|(?:^|[._/-])(?:test|spec)[._-]/i;
