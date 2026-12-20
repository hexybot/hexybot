import assert from "node:assert/strict";

export type UpstreamItemKind = "commit" | "release";
export type UpstreamItemStatus =
  | "discovered"
  | "proposed"
  | "verified"
  | "merged"
  | "released"
  | "deployed"
  | "skipped"
  | "blocked"
  | "failed";

export type UpstreamTransition = {
  from: UpstreamItemStatus;
  to: UpstreamItemStatus;
  at: string;
  reason?: string;
  prNumber?: number;
  prUrl?: string;
  tag?: string;
  artifactDigest?: string;
};

export type UpstreamLedgerItem = {
  kind: UpstreamItemKind;
  ref: string;
  status: UpstreamItemStatus;
  title?: string;
  releaseId?: number;
  prNumber?: number;
  prUrl?: string;
  tag?: string;
  artifactDigest?: string;
  reason?: string;
  updatedAt: string;
  history: UpstreamTransition[];
};

export type UpstreamLedger = {
  version: 1;
  source: string;
  branch: string;
  items: UpstreamLedgerItem[];
};

const transitions: Record<UpstreamItemStatus, ReadonlySet<UpstreamItemStatus>> = {
  discovered: new Set(["proposed", "skipped", "blocked", "failed"]),
  proposed: new Set(["verified", "merged", "skipped", "blocked", "failed"]),
  verified: new Set(["merged", "blocked", "failed"]),
  merged: new Set(["released", "deployed"]),
  released: new Set(["deployed"]),
  deployed: new Set([]),
  skipped: new Set([]),
  blocked: new Set(["proposed", "skipped", "failed"]),
  failed: new Set(["proposed", "skipped", "blocked"]),
};

const handledStatuses = new Set<UpstreamItemStatus>([
  "proposed",
  "verified",
  "merged",
  "released",
  "deployed",
  "skipped",
]);

const repoPattern = /^[a-z0-9][a-z0-9-]{0,38}\/[a-z0-9_][a-z0-9_.-]{0,99}$/i;
const shaPattern = /^[0-9a-f]{40}$/;
const tagPattern = /^v[0-9]+\.[0-9]+\.[0-9]+$/;
const digestPattern = /^sha256:[0-9a-f]{64}$/;
const validStatuses = new Set<string>(Object.keys(transitions));

function validateTimestamp(at: string) {
  assert(typeof at === "string" && Number.isFinite(Date.parse(at)), "Invalid ISO timestamp");
  return at;
}

function validateRef(kind: UpstreamItemKind, ref: string) {
  if (kind === "commit") assert.match(ref, shaPattern, "Expected 40-char lowercase commit SHA");
  else assert.match(ref, tagPattern, "Expected v-prefixed semver release tag");
}

function validatePrUrl(url?: string) {
  if (url === undefined) return;
  const parsed = new URL(url);
  assert(
    parsed.protocol === "https:" && parsed.hostname === "github.com" && !parsed.search,
    "Invalid GitHub PR URL",
  );
}

export function createLedger(source: string, branch: string): UpstreamLedger {
  assert.match(source, repoPattern, "Invalid source repository");
  assert.match(branch, /^[a-z0-9_][a-z0-9_./-]{0,127}$/i, "Invalid branch name");
  assert(!branch.includes(".."), "Invalid branch name");
  return { version: 1, source, branch, items: [] };
}

export function findUpstreamItem(ledger: UpstreamLedger, kind: UpstreamItemKind, ref: string) {
  return ledger.items.find((item) => item.kind === kind && item.ref === ref);
}

export function isUpstreamHandled(ledger: UpstreamLedger, kind: UpstreamItemKind, ref: string) {
  const item = findUpstreamItem(ledger, kind, ref);
  return item !== undefined && handledStatuses.has(item.status);
}

export function recordUpstreamItem(
  ledger: UpstreamLedger,
  input: {
    kind: UpstreamItemKind;
    ref: string;
    title?: string;
    releaseId?: number;
    at?: string;
  },
): UpstreamLedgerItem {
  validateRef(input.kind, input.ref);
  assert(
    findUpstreamItem(ledger, input.kind, input.ref) === undefined,
    `Duplicate upstream ledger entry for ${input.kind} ${input.ref}`,
  );
  if (input.releaseId !== undefined) {
    assert(Number.isSafeInteger(input.releaseId) && input.releaseId > 0, "Invalid release ID");
  }
  const at = validateTimestamp(input.at ?? new Date().toISOString());
  const item: UpstreamLedgerItem = {
    kind: input.kind,
    ref: input.ref,
    status: "discovered",
    ...(input.title !== undefined ? { title: input.title.slice(0, 300) } : {}),
    ...(input.releaseId !== undefined ? { releaseId: input.releaseId } : {}),
    updatedAt: at,
    history: [],
  };
  ledger.items.push(item);
  return item;
}

export function transitionUpstreamItem(
  ledger: UpstreamLedger,
  kind: UpstreamItemKind,
  ref: string,
  to: UpstreamItemStatus,
  meta: {
    at?: string;
    reason?: string;
    prNumber?: number;
    prUrl?: string;
    tag?: string;
    artifactDigest?: string;
  } = {},
): UpstreamLedgerItem {
  const item = findUpstreamItem(ledger, kind, ref);
  assert(item, `Unknown upstream ledger entry for ${kind} ${ref}`);
  assert(
    transitions[item.status].has(to),
    `Illegal upstream transition ${item.status} -> ${to} for ${kind} ${ref}`,
  );
  if (meta.prNumber !== undefined) {
    assert(Number.isSafeInteger(meta.prNumber) && meta.prNumber > 0, "Invalid PR number");
  }
  validatePrUrl(meta.prUrl);
  if (meta.tag !== undefined) assert.match(meta.tag, tagPattern, "Invalid release tag");
  if (meta.artifactDigest !== undefined) {
    assert.match(meta.artifactDigest, digestPattern, "Invalid artifact digest");
  }
  const at = validateTimestamp(meta.at ?? new Date().toISOString());
  const reason = meta.reason?.slice(0, 400);
  const entry: UpstreamTransition = {
    from: item.status,
    to,
    at,
    ...(reason !== undefined ? { reason } : {}),
    ...(meta.prNumber !== undefined ? { prNumber: meta.prNumber } : {}),
    ...(meta.prUrl !== undefined ? { prUrl: meta.prUrl } : {}),
    ...(meta.tag !== undefined ? { tag: meta.tag } : {}),
    ...(meta.artifactDigest !== undefined ? { artifactDigest: meta.artifactDigest } : {}),
  };
  item.status = to;
  item.updatedAt = at;
  if (reason !== undefined) item.reason = reason;
  if (meta.prNumber !== undefined) item.prNumber = meta.prNumber;
  if (meta.prUrl !== undefined) item.prUrl = meta.prUrl;
  if (meta.tag !== undefined) item.tag = meta.tag;
  if (meta.artifactDigest !== undefined) item.artifactDigest = meta.artifactDigest;
  item.history.push(entry);
  return item;
}

export function serializeLedger(ledger: UpstreamLedger) {
  return `${JSON.stringify(ledger, null, 2)}\n`;
}

export function parseLedger(raw: string): UpstreamLedger {
  const value: unknown = JSON.parse(raw);
  assert(value && typeof value === "object" && !Array.isArray(value), "Invalid ledger object");
  const data = value as Record<string, unknown>;
  assert.equal(data.version, 1, "Unsupported ledger version");
  assert(typeof data.source === "string" && typeof data.branch === "string", "Missing source");
  const ledger = createLedger(data.source, data.branch);
  assert(Array.isArray(data.items), "Ledger items must be an array");
  const seen = new Set<string>();
  for (const row of data.items) {
    assert(row && typeof row === "object" && !Array.isArray(row), "Invalid ledger item");
    const item = row as Record<string, unknown>;
    assert(item.kind === "commit" || item.kind === "release", "Invalid item kind");
    assert(typeof item.ref === "string", "Invalid item ref");
    validateRef(item.kind, item.ref);
    const key = `${item.kind}:${item.ref}`;
    assert(!seen.has(key), `Duplicate ledger item ${key}`);
    seen.add(key);
    assert(
      typeof item.status === "string" && validStatuses.has(item.status),
      "Invalid item status",
    );
    assert(typeof item.updatedAt === "string", "Invalid item updatedAt");
    validateTimestamp(item.updatedAt);
    assert(Array.isArray(item.history), "Invalid item history");
    if (typeof item.prUrl === "string") validatePrUrl(item.prUrl);
    if (typeof item.tag === "string") assert.match(item.tag, tagPattern, "Invalid release tag");
    if (typeof item.artifactDigest === "string") {
      assert.match(item.artifactDigest, digestPattern, "Invalid artifact digest");
    }
    ledger.items.push(item as UpstreamLedgerItem);
  }
  return ledger;
}
