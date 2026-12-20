import assert from "node:assert/strict";
import { fetchGitHubJson } from "../maintenance/index.ts";

export type UpstreamTarget = {
  repo: string;
  base: string;
  head: string;
};

export type UpstreamPortFile = {
  path: string;
  previousPath?: string;
  status: string;
  additions: number;
  deletions: number;
  patch: string;
  quarantinedPath: string;
  protected: boolean;
};

export type UpstreamPortSkipped = {
  path: string;
  reason: string;
};

export type UpstreamPortResult = {
  source: UpstreamTarget;
  totalCommits: number;
  commits: { sha: string; message: string }[];
  files: UpstreamPortFile[];
  skipped: UpstreamPortSkipped[];
  bytes: number;
  incomplete: boolean;
};

export type UpstreamHandoff = {
  kind: "upstream-handoff";
  source: string;
  branch: string;
  base: string;
  head: string;
  reason: "conflict" | "protected-path" | "license-or-submodule" | "history" | "other";
  conflicts: string[];
  protectedPaths: string[];
  compareUrl: string;
  stableTag?: string;
  detail?: string;
};

const repoPattern = /^[a-z0-9][a-z0-9-]{0,38}\/[a-z0-9_][a-z0-9_.-]{0,99}$/i;
const shaPattern = /^[0-9a-f]{40}$/;
const rangePattern = /\b([0-9a-f]{40})\.\.\.([0-9a-f]{40})\b/;
const licenseOrSubmodule = /^(?:LICENSE|NOTICE)(?:[._-].*)?$|^\.gitmodules$/i;

export function parseUpstreamTarget(input: unknown): UpstreamTarget {
  assert(input && typeof input === "object" && !Array.isArray(input), "Invalid upstream target");
  const u = input as Record<string, unknown>;
  assert(typeof u.repo === "string", "Upstream repo is required");
  assert.match(u.repo, repoPattern, "Invalid upstream repository");
  assert(
    typeof u.base === "string" && typeof u.head === "string",
    "Upstream base and head are required",
  );
  assert.match(u.base, shaPattern, "Upstream base must be a 40-char commit SHA");
  assert.match(u.head, shaPattern, "Upstream head must be a 40-char commit SHA");
  assert(u.base !== u.head, "Upstream base and head must differ");
  return { repo: u.repo, base: u.base, head: u.head };
}

export function resolveUpstreamRange(policyTarget: UpstreamTarget, instruction?: unknown) {
  const baseTarget = parseUpstreamTarget(policyTarget);
  if (typeof instruction !== "string") return baseTarget;
  const match = rangePattern.exec(instruction);
  if (!match?.[1] || !match[2] || match[1] === match[2]) return baseTarget;
  return { repo: baseTarget.repo, base: match[1], head: match[2] };
}

export function quarantineWorkflowPath(path: string) {
  return path.startsWith(".github/workflows/")
    ? `.github/upstream-workflows/${path.slice(".github/workflows/".length)}`
    : path;
}

export function updateUpstreamPin(currentPin: string, nextSha: string) {
  assert.match(currentPin.trim(), shaPattern, "Invalid current upstream pin");
  assert.match(nextSha, shaPattern, "Invalid next upstream commit SHA");
  return `${nextSha}\n`;
}

function isProtectedUpstreamPath(path: string, protectedDir?: string) {
  if (licenseOrSubmodule.test(path)) return true;
  if (path === ".hexybot" || path.startsWith(".hexybot/")) return true;
  if (protectedDir && (path === protectedDir || path.startsWith(`${protectedDir}/`))) return true;
  return false;
}

function validateFilePath(path: string) {
  return (
    path.length > 0 &&
    path.length <= 500 &&
    !path.includes("\\") &&
    !path.split("/").some((part) => part === "" || part === "." || part === "..")
  );
}

export async function fetchUpstreamPort(
  input: UpstreamTarget,
  options: {
    request?: typeof fetch;
    token?: string;
    maxFiles?: number;
    maxBytes?: number;
    protectedDir?: string;
    allowPartialFiles?: boolean;
  } = {},
): Promise<UpstreamPortResult> {
  const source = parseUpstreamTarget(input);
  const request = options.request ?? fetch;
  // Never pass an implicit credential. Callers opt in explicitly for public-source rate limits.
  const token = options.token ?? "";
  const maxFiles = Math.min(Math.max(options.maxFiles ?? 50, 1), 250);
  const maxBytes = Math.min(Math.max(options.maxBytes ?? 64_000, 1_000), 512_000);
  const allowPartial = options.allowPartialFiles ?? true;
  const enc = encodeURIComponent;
  const root = `/repos/${source.repo.split("/").map(enc).join("/")}`;
  const { data, more } = await fetchGitHubJson(
    `${root}/compare/${source.base}...${source.head}?per_page=100`,
    token,
    request,
    4_000_000,
  );
  assert(data && typeof data === "object" && !Array.isArray(data), "Invalid compare response");
  const result = data as Record<string, unknown>;
  assert(result.status === "ahead", "Select a forward upstream range");
  const rawFiles = Array.isArray(result.files) ? result.files : [];
  assert(rawFiles.length > 0, "No changed files in upstream range");

  const commits = Array.isArray(result.commits)
    ? result.commits.slice(0, 100).flatMap((row) => {
        if (!row || typeof row !== "object") return [];
        const c = row as Record<string, unknown>;
        if (typeof c.sha !== "string") return [];
        const message =
          typeof (c.commit as Record<string, unknown> | undefined)?.message === "string"
            ? ((c.commit as { message: string }).message.split("\n")[0] ?? "").slice(0, 200)
            : "";
        return [{ sha: c.sha, message }];
      })
    : [];
  const totalCommits =
    typeof result.total_commits === "number" && Number.isSafeInteger(result.total_commits)
      ? result.total_commits
      : commits.length;

  const files: UpstreamPortFile[] = [];
  const skipped: UpstreamPortSkipped[] = [];
  let bytes = 0;
  let incomplete = more || totalCommits > commits.length;

  for (const row of rawFiles) {
    if (!row || typeof row !== "object") continue;
    const f = row as Record<string, unknown>;
    const path = typeof f.filename === "string" ? f.filename : "";
    if (!validateFilePath(path)) {
      skipped.push({ path: path.slice(0, 120) || "<invalid>", reason: "invalid-path" });
      continue;
    }
    if (files.length >= maxFiles) {
      skipped.push({ path, reason: "file-limit" });
      incomplete = true;
      continue;
    }
    if (typeof f.patch !== "string" || f.patch.length === 0) {
      skipped.push({ path, reason: "missing-patch" });
      continue;
    }
    const patchBytes = Buffer.byteLength(f.patch, "utf8");
    if (bytes + patchBytes > maxBytes) {
      skipped.push({ path, reason: "byte-limit" });
      incomplete = true;
      continue;
    }
    bytes += patchBytes;
    files.push({
      path,
      ...(typeof f.previous_filename === "string" ? { previousPath: f.previous_filename } : {}),
      status: typeof f.status === "string" ? f.status : "modified",
      additions: Number.isSafeInteger(f.additions) ? (f.additions as number) : 0,
      deletions: Number.isSafeInteger(f.deletions) ? (f.deletions as number) : 0,
      patch: f.patch,
      quarantinedPath: quarantineWorkflowPath(path),
      protected: isProtectedUpstreamPath(path, options.protectedDir),
    });
  }

  if (!allowPartial && skipped.length > 0) {
    throw new Error("Incomplete upstream patch.");
  }
  assert(files.length > 0 || skipped.length > 0, "No usable upstream changes found");
  return { source, totalCommits, commits, files, skipped, bytes, incomplete };
}

export function formatPortEvidence(port: UpstreamPortResult, maxChars: number) {
  const limit = Math.max(maxChars, 120);
  const header = [
    `Upstream ${port.source.repo} ${port.source.base.slice(0, 12)}...${port.source.head.slice(0, 12)}`,
    `commits: ${port.totalCommits}${port.incomplete ? " (partial)" : ""}`,
    `files: ${port.files.length}, skipped: ${port.skipped.length}`,
  ].join(" | ");
  const lines = [header];
  if (port.skipped.length > 0) {
    lines.push(
      `Skipped (checkout required): ${port.skipped
        .slice(0, 8)
        .map((s) => `${s.path} (${s.reason})`)
        .join(", ")}`,
    );
  }
  for (const file of port.files) {
    const label =
      file.quarantinedPath !== file.path ? `${file.path} -> ${file.quarantinedPath}` : file.path;
    const marker = file.protected ? " [protected]" : "";
    const meta = `--- ${label}${marker} (+${file.additions}/-${file.deletions})`;
    const candidate = `${lines.join("\n")}\n${meta}\n${file.patch}`;
    if (candidate.length <= limit) {
      lines.push(meta, file.patch);
      continue;
    }
    const metaOnly = `${lines.join("\n")}\n${meta} [patch truncated]`;
    if (metaOnly.length <= limit) {
      lines.push(`${meta} [patch truncated]`);
    } else break;
  }
  return lines.join("\n").slice(0, limit);
}

const handoffReasons = new Set<string>([
  "conflict",
  "protected-path",
  "license-or-submodule",
  "history",
  "other",
]);

export function parseUpstreamHandoff(raw: string): UpstreamHandoff {
  const parsed: unknown = JSON.parse(raw);
  assert(parsed && typeof parsed === "object" && !Array.isArray(parsed), "Invalid handoff JSON");
  const h = parsed as Record<string, unknown>;
  assert.equal(h.kind, "upstream-handoff", "Unexpected handoff kind");
  assert(typeof h.source === "string", "Missing handoff source");
  assert.match(h.source, repoPattern, "Invalid handoff source");
  assert(typeof h.branch === "string" && h.branch.length > 0, "Missing handoff branch");
  assert(typeof h.base === "string" && typeof h.head === "string", "Missing handoff commit range");
  assert.match(h.base, shaPattern, "Invalid handoff base SHA");
  assert.match(h.head, shaPattern, "Invalid handoff head SHA");
  assert(typeof h.reason === "string" && handoffReasons.has(h.reason), "Invalid handoff reason");
  const strings = (v: unknown) =>
    Array.isArray(v)
      ? v.filter((item): item is string => typeof item === "string" && item.length <= 500)
      : [];
  assert(typeof h.compareUrl === "string", "Missing handoff compareUrl");
  const url = new URL(h.compareUrl);
  assert(url.protocol === "https:" && url.hostname === "github.com", "Invalid handoff compareUrl");
  return {
    kind: "upstream-handoff",
    source: h.source,
    branch: h.branch,
    base: h.base,
    head: h.head,
    reason: h.reason as UpstreamHandoff["reason"],
    conflicts: strings(h.conflicts),
    protectedPaths: strings(h.protectedPaths),
    compareUrl: h.compareUrl,
    ...(typeof h.stableTag === "string" ? { stableTag: h.stableTag } : {}),
    ...(typeof h.detail === "string" ? { detail: h.detail.slice(0, 400) } : {}),
  };
}
