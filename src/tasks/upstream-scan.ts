import assert from "node:assert/strict";
import { fetchGitHubJson } from "../maintenance/index.ts";
import { isUpstreamHandled, type UpstreamLedger } from "./upstream-ledger.ts";

export type UpstreamRisk =
  "license" | "workflow" | "lockfile" | "migration" | "submodule" | "overlay-collision";

export type UpstreamScanCommit = {
  sha: string;
  message: string;
};

export type UpstreamScanResult = {
  upstream: string;
  base: string;
  head: string;
  commits: UpstreamScanCommit[];
  files: string[];
  risks: UpstreamRisk[];
  skippedHandled: number;
  incomplete: boolean;
};

const repoPattern = /^[a-z0-9][a-z0-9-]{0,38}\/[a-z0-9_][a-z0-9_.-]{0,99}$/i;
const refPattern = /^[a-z0-9_-][a-z0-9_.-]*$/i;
const lockfilePattern =
  /(?:^|\/)(?:package-lock\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb?|Cargo\.lock|poetry\.lock|go\.sum)$/i;
const migrationPattern = /(?:^|\/)(?:migrations?|drizzle)\/|\.sql$/i;
const licensePattern = /^(?:LICENSE|NOTICE)(?:[._-].*)?$/i;

export function classifyUpstreamRisks(files: string[], protectedDir?: string): UpstreamRisk[] {
  const risks = new Set<UpstreamRisk>();
  const prefix = protectedDir ? `${protectedDir.replace(/\/+$/, "")}/` : undefined;
  for (const file of files) {
    if (licensePattern.test(file)) risks.add("license");
    if (file === ".gitmodules") risks.add("submodule");
    if (file.startsWith(".github/workflows/")) risks.add("workflow");
    if (lockfilePattern.test(file)) risks.add("lockfile");
    if (migrationPattern.test(file)) risks.add("migration");
    if (prefix && (file === protectedDir || file.startsWith(prefix))) {
      risks.add("overlay-collision");
    }
    if (file === ".hexybot" || file.startsWith(".hexybot/")) risks.add("overlay-collision");
  }
  return [...risks];
}

export async function scanUpstream(
  config: {
    repo: string;
    upstream: string;
    base: string;
    head?: string;
    protectedDir?: string;
  },
  token: string,
  options: {
    request?: typeof fetch;
    ledger?: UpstreamLedger;
    maxPages?: number;
  } = {},
): Promise<UpstreamScanResult> {
  assert.match(config.repo, repoPattern, "Invalid downstream repository");
  assert.match(config.upstream, repoPattern, "Invalid upstream repository");
  const head = config.head ?? "main";
  assert.match(config.base, refPattern, "Invalid base ref");
  assert(!config.base.includes(".."), "Invalid base ref");
  assert.match(head, refPattern, "Invalid head ref");
  assert(!head.includes(".."), "Invalid head ref");
  assert(typeof token === "string" && token.length > 0, "GitHub token is required");

  const maxPages = Math.min(Math.max(options.maxPages ?? 5, 1), 10);
  const request = options.request ?? fetch;
  const enc = encodeURIComponent;
  const root = `/repos/${config.upstream.split("/").map(enc).join("/")}`;
  const commits: UpstreamScanCommit[] = [];
  const fileSet = new Set<string>();
  const seenShas = new Set<string>();
  let totalCommits = 0;
  let incomplete = false;
  let skippedHandled = 0;

  for (let page = 1; page <= maxPages; page++) {
    const query = page === 1 ? "?per_page=100" : `?per_page=100&page=${page}`;
    const { data, more } = await fetchGitHubJson(
      `${root}/compare/${enc(config.base)}...${enc(head)}${query}`,
      token,
      request,
    );
    assert(data && typeof data === "object" && !Array.isArray(data), "Invalid compare response");
    const payload = data as Record<string, unknown>;
    if (typeof payload.total_commits === "number" && Number.isSafeInteger(payload.total_commits)) {
      totalCommits = Math.max(totalCommits, payload.total_commits);
    }
    const rows = Array.isArray(payload.commits) ? payload.commits : [];
    for (const row of rows) {
      if (!row || typeof row !== "object") continue;
      const c = row as Record<string, unknown>;
      if (typeof c.sha !== "string" || seenShas.has(c.sha)) continue;
      seenShas.add(c.sha);
      if (options.ledger && isUpstreamHandled(options.ledger, "commit", c.sha)) {
        skippedHandled++;
        continue;
      }
      const commitObj = c.commit as Record<string, unknown> | undefined;
      const rawMessage = typeof commitObj?.message === "string" ? commitObj.message : "";
      commits.push({ sha: c.sha, message: rawMessage.split("\n")[0]?.slice(0, 300) ?? "" });
    }
    const files = Array.isArray(payload.files) ? payload.files : [];
    for (const row of files) {
      if (
        row &&
        typeof row === "object" &&
        typeof (row as Record<string, unknown>).filename === "string"
      ) {
        fileSet.add((row as { filename: string }).filename);
      }
    }
    if (!more) break;
    if (page === maxPages) incomplete = true;
  }

  if (totalCommits > seenShas.size) incomplete = true;
  const files = [...fileSet].sort();
  return {
    upstream: config.upstream,
    base: config.base,
    head,
    commits,
    files,
    risks: classifyUpstreamRisks(files, config.protectedDir),
    skippedHandled,
    incomplete,
  };
}
