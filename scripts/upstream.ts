import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";
import { investigate } from "../src/maintenance/index.ts";
import type { UpstreamHandoff } from "../src/tasks/upstream-port.ts";

type Policy = {
  ownerId: number;
  repositoryId: number;
  source: string;
  sourceId: number;
  branch: string;
  directory: string;
  stable: boolean;
  stableBranch?: string;
  upstreamDepth?: number;
  downstreamDepth?: number;
};
const oid = (s: string) => {
  assert.match(s, /^[0-9a-f]{40}$/, "Expected a full Git commit ID");
  return s;
};
const positive = (n: unknown): n is number =>
  typeof n === "number" && Number.isSafeInteger(n) && n > 0;
const validBranch = (name: string) =>
  /^[a-z0-9_][a-z0-9_./-]{0,127}$/i.test(name) &&
  !name.includes("..") &&
  !name.endsWith(".lock") &&
  !name.endsWith(".");

export function policy(input: unknown, owner: string, repo: string): Policy {
  assert(input && typeof input === "object" && !Array.isArray(input));
  const p = input as Policy;
  assert(positive(p.ownerId) && positive(p.repositoryId) && positive(p.sourceId));
  assert(
    String(p.ownerId) === owner && String(p.repositoryId) === repo && p.sourceId !== p.repositoryId,
    "Repository enrollment mismatch",
  );
  assert.match(p.source, /^[a-z0-9][a-z0-9-]{0,38}\/[a-z0-9_][a-z0-9_.-]{0,99}$/i);
  assert.match(p.branch, /^[a-z0-9_][a-z0-9_.-]{0,127}$/i);
  assert(!p.branch.includes("..") && !p.branch.endsWith(".lock") && !p.branch.endsWith("."));
  assert.match(p.directory, /^[a-z][a-z0-9_-]{0,63}$/i);
  assert.equal(typeof p.stable, "boolean");
  if (p.stableBranch !== undefined) {
    assert(typeof p.stableBranch === "string" && validBranch(p.stableBranch));
  }
  if (p.upstreamDepth !== undefined) {
    assert(positive(p.upstreamDepth) && p.upstreamDepth <= 10_000, "Invalid upstreamDepth");
  }
  if (p.downstreamDepth !== undefined) {
    assert(positive(p.downstreamDepth) && p.downstreamDepth <= 10_000, "Invalid downstreamDepth");
  }
  return p;
}

const version = /^v[0-9]+\.[0-9]+\.[0-9]+$/;
export function fetchReleases(
  api: (suffix: string) => unknown,
  options: { maxPages?: number } = {},
) {
  const maxPages = Math.min(Math.max(options.maxPages ?? 5, 1), 10);
  const all: unknown[] = [];
  for (let page = 1; page <= maxPages; page++) {
    const batch = api(`/releases?per_page=100&page=${page}`);
    assert(Array.isArray(batch), "Expected releases array");
    all.push(...batch);
    if (batch.length < 100) break;
  }
  return all;
}

export function stableReleases(history: string, rows: unknown, refs: string) {
  assert(Array.isArray(rows) && rows.length <= 1000);
  const tags = new Map<string, string>();
  for (const line of refs.split("\n")) {
    const match = /^([0-9a-f]{40})\trefs\/tags\/(v[0-9]+\.[0-9]+\.[0-9]+)(\^\{\})?$/.exec(line);
    if (match?.[1] && match[2] && (match[3] || !tags.has(match[2]))) tags.set(match[2], match[1]);
  }
  const known = new Map<string, number>();
  assert(history.endsWith("\n"));
  for (const line of history.trimEnd().split("\n")) {
    const [name, sha, id, ...rest] = line.split(" ");
    assert(
      name && version.test(name) && sha && positive(Number(id)) && !rest.length && !known.has(name),
    );
    assert(tags.get(name) === sha, "Previously recorded stable tag disappeared or moved");
    known.set(name, Number(id));
  }
  const last = [...known.keys()].at(-1);
  const additions: string[] = [];
  // The API can order by creation, even when an older draft was published later.
  const published = rows.filter((r) => !r.draft && !r.prerelease);
  for (const r of published) {
    assert(typeof r.published_at === "string" && Number.isFinite(Date.parse(r.published_at)));
  }
  for (const r of published.sort(
    (a, b) => Date.parse(b.published_at) - Date.parse(a.published_at) || b.id - a.id,
  )) {
    assert(
      typeof r.tag_name === "string" &&
        typeof r.draft === "boolean" &&
        typeof r.prerelease === "boolean",
    );
    if (r.draft || r.prerelease || !version.test(r.tag_name)) continue;
    const tag = r.tag_name;
    assert(positive(r.id) && tags.has(tag), "Missing stable tag or release ID");
    if (known.has(tag)) assert(known.get(tag) === r.id, "Stable release was replaced");
    else additions.push(`${tag} ${tags.get(tag)} ${r.id}\n`);
    if (tag === last) return history + additions.reverse().join("");
  }
  throw new Error("Missing stable baseline in the fetched releases");
}

export function sanitizeGitError(command: string, rawStderr: string) {
  const cleaned = rawStderr
    .replace(/https?:\/\/[^@\s/]+@/gi, "https://[redacted]@")
    .replace(/\b(?:ghp|ghs|gho|ghu|github_pat)_[A-Za-z0-9_]+/g, "[redacted]")
    // biome-ignore lint/suspicious/noControlCharactersInRegex: strip terminal control bytes from git stderr
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, "")
    .replace(/\r\n?/g, "\n")
    .trim()
    .slice(0, 400);
  const suffix = cleaned ? ` ${cleaned}` : "";
  return `Git ${command} failed.${suffix} Check history depth, conflicts and repository access.`;
}

export function buildHandoff(input: {
  source: string;
  branch: string;
  base: string;
  head: string;
  reason: UpstreamHandoff["reason"];
  conflicts?: string[];
  protectedPaths?: string[];
  stableTag?: string;
  detail?: string;
}): UpstreamHandoff {
  oid(input.base);
  oid(input.head);
  return {
    kind: "upstream-handoff",
    source: input.source,
    branch: input.branch,
    base: input.base,
    head: input.head,
    reason: input.reason,
    conflicts: input.conflicts ?? [],
    protectedPaths: input.protectedPaths ?? [],
    compareUrl: `https://github.com/${input.source}/compare/${input.base}...${input.head}`,
    ...(input.stableTag !== undefined ? { stableTag: input.stableTag } : {}),
    ...(input.detail !== undefined ? { detail: input.detail.slice(0, 400) } : {}),
  };
}

function classifyErrorReason(message: string): {
  reason: UpstreamHandoff["reason"];
  conflicts: string[];
  protectedPaths: string[];
} {
  const conflicts = [...message.matchAll(/Merge conflict in ([^\n]+)/g)]
    .map((m) => m[1]?.trim() ?? "")
    .filter(Boolean);
  if (conflicts.length > 0 || /merge-tree/i.test(message)) {
    return { reason: "conflict", conflicts, protectedPaths: [] };
  }
  if (/Protected paths changed|Reserved upstream path/i.test(message)) {
    return { reason: "protected-path", conflicts: [], protectedPaths: [] };
  }
  if (/license or submodule/i.test(message)) {
    return { reason: "license-or-submodule", conflicts: [], protectedPaths: [] };
  }
  if (/Rewritten history|shallow fetch|Upstream rewound|base moved/i.test(message)) {
    return { reason: "history", conflicts: [], protectedPaths: [] };
  }
  return { reason: "other", conflicts: [], protectedPaths: [] };
}

export async function publishReviewPr(input: {
  repo: string;
  owner: string;
  base: string;
  head: string;
  title: string;
  body: string;
  token: string;
  request?: typeof fetch;
}): Promise<{ number: number; url: string; action: "created" | "updated" }> {
  assert(input.token.length > 0, "Token is required to publish a review PR");
  const request = input.request ?? fetch;
  const headers = {
    Accept: "application/vnd.github+json",
    Authorization: `Bearer ${input.token}`,
    "Content-Type": "application/json",
    "X-GitHub-Api-Version": "2022-11-28",
  };
  const apiBase = `https://api.github.com/repos/${input.repo}/pulls`;
  const checkStatus = (status: number, step: string) => {
    if (status === 403) {
      throw new Error(
        `GitHub PR ${step} failed (HTTP 403): token is not permitted to create or update pull requests. Supply a scoped App token or set pr-fallback=summary.`,
      );
    }
    if (status < 200 || status >= 300) {
      throw new Error(`GitHub PR ${step} failed (HTTP ${status}).`);
    }
  };
  const query = new URLSearchParams({
    state: "open",
    head: `${input.owner}:${input.head}`,
    base: input.base,
  });
  const listRes = await request(`${apiBase}?${query.toString()}`, {
    method: "GET",
    headers,
    redirect: "error",
    signal: AbortSignal.timeout(15000),
  });
  checkStatus(listRes.status, "lookup");
  const list = (await listRes.json()) as { number?: number; html_url?: string }[];
  assert(Array.isArray(list), "Invalid pull request list response");
  const existing = list[0];
  if (existing && positive(existing.number) && typeof existing.html_url === "string") {
    const patchRes = await request(`${apiBase}/${existing.number}`, {
      method: "PATCH",
      headers,
      body: JSON.stringify({ title: input.title, body: input.body }),
      redirect: "error",
      signal: AbortSignal.timeout(15000),
    });
    checkStatus(patchRes.status, "update");
    const updated = (await patchRes.json()) as { number: number; html_url: string };
    return { number: updated.number, url: updated.html_url, action: "updated" };
  }
  const createRes = await request(apiBase, {
    method: "POST",
    headers,
    body: JSON.stringify({
      title: input.title,
      body: input.body,
      head: input.head,
      base: input.base,
    }),
    redirect: "error",
    signal: AbortSignal.timeout(15000),
  });
  checkStatus(createRes.status, "create");
  const created = (await createRes.json()) as { number: number; html_url: string };
  assert(positive(created.number) && typeof created.html_url === "string");
  return { number: created.number, url: created.html_url, action: "created" };
}

// Use Git plumbing only. Never check out the source or execute project scripts.
function repository(cwd: string) {
  return (args: string[], input?: string) => {
    try {
      return execFileSync(
        "git",
        [
          "-c",
          "core.hooksPath=/dev/null",
          "-c",
          "commit.gpgSign=false",
          "-c",
          "user.name=HexyBot",
          "-c",
          "user.email=41898282+github-actions[bot]@users.noreply.github.com",
          ...args,
        ],
        {
          cwd,
          input: input === undefined ? undefined : Buffer.from(input, "latin1"),
          maxBuffer: 8 * 1024 * 1024,
          env: {
            PATH: process.env.PATH,
            GIT_CONFIG_NOSYSTEM: "1",
            GIT_CONFIG_GLOBAL: "/dev/null",
            GIT_TERMINAL_PROMPT: "0",
          },
          stdio: ["pipe", "pipe", "pipe"],
        },
      )
        .toString("latin1")
        .replace(/\n$/, "");
    } catch (error) {
      const stderr =
        error && typeof error === "object" && "stderr" in error
          ? String((error as { stderr?: Buffer | string }).stderr ?? "")
          : "";
      throw new Error(sanitizeGitError(args[0] ?? "command", stderr));
    }
  };
}

export function prepare(
  cwd: string,
  p: Policy,
  local: string,
  head: string,
  releases: string,
  previous?: string,
) {
  const git = repository(cwd);
  oid(local);
  oid(head);
  const pin = (ref: string) => oid(git(["show", `${oid(ref)}:${p.directory}/upstream.sha`]));
  const records = (ref: string) =>
    p.stable ? `${git(["show", `${ref}:${p.directory}/stable.txt`])}\n` : "";
  const base = pin(local);
  const current = records(local);
  assert(releases.startsWith(current) && (p.stable || !releases), "Release history changed");
  if (head === base && releases === current) return;
  const ancestor = (a: string, b: string) => git(["merge-base", a, b]) === a;
  const archive = ".github/upstream-workflows";
  const tree = (ref: string) => git(["ls-tree", "-z", ref]).split("\0").filter(Boolean);
  const path = (entry: string) => entry.slice(entry.indexOf("\t") + 1);
  const write = (entries: string[]) => git(["mktree", "-z"], entries.map((e) => `${e}\0`).join(""));
  const replace = (ref: string, name: string, entry: string) =>
    write([...tree(ref).filter((e) => path(e) !== name), `${entry}\t${name}`]);
  function normalize(ref: string) {
    assert(
      !git(["ls-tree", ref, "--", p.directory, archive, ".hexybot"]),
      "Reserved upstream path",
    );
    if (!git(["ls-tree", ref, "--", ".github/workflows"])) return ref;
    const items = tree(`${ref}:.github`).map((e) =>
      path(e) === "workflows" ? e.replace(/\tworkflows$/, "\tupstream-workflows") : e,
    );
    const root = replace(ref, ".github", `040000 tree ${write(items)}`);
    return git(["commit-tree", root, "-m", "Temporary source snapshot"]);
  }
  function candidate(target: string, history: string) {
    assert(ancestor(base, target), "Rewritten history or shallow fetch");
    assert(
      !git(["diff", "--name-only", base, target, "--", "LICENSE*", "NOTICE*", ".gitmodules"]),
      "Review license or submodule changes",
    );
    const merged = oid(
      git([
        "merge-tree",
        "--write-tree",
        `--merge-base=${normalize(base)}`,
        local,
        normalize(target),
      ]),
    );
    assert(
      !git([
        "diff",
        "--name-only",
        local,
        merged,
        "--",
        ".github/workflows",
        ".hexybot",
        p.directory,
      ]),
      "Protected paths changed",
    );
    const blob = (data: string) => `100644 blob ${git(["hash-object", "-w", "--stdin"], data)}`;
    let dir = replace(`${merged}:${p.directory}`, "upstream.sha", blob(`${target}\n`));
    if (p.stable) dir = replace(dir, "stable.txt", blob(history));
    return replace(merged, p.directory, `040000 tree ${dir}`);
  }
  let parent = local;
  if (previous && !ancestor(oid(previous), local)) {
    const old = pin(previous),
      recorded = records(previous);
    assert(
      recorded.startsWith(current) && releases.startsWith(recorded),
      "Pending release history changed",
    );
    assert(
      ancestor(local, previous) &&
        candidate(old, recorded) === git(["rev-parse", `${previous}^{tree}`]),
      "Review branch edited or base moved",
    );
    assert(ancestor(old, head), "Upstream rewound");
    if (old === head && releases === recorded) return;
    parent = previous;
  }
  const message = `Track ${p.source} at ${head.slice(0, 12)}\n\nhttps://github.com/${p.source}/compare/${base}...${head}`;
  return oid(git(["commit-tree", candidate(head, releases), "-p", parent, "-m", message]));
}

export function destination(
  p: Policy,
  repository: {
    id: number;
    owner: { id: number };
    private: boolean;
    full_name: string;
    default_branch: string;
  },
  name: string,
  ref: string,
  event: string,
) {
  assert(event === "schedule" || event === "workflow_dispatch", "Dispatch or schedule only");
  assert(
    repository.id === p.repositoryId &&
      repository.owner.id === p.ownerId &&
      repository.full_name === name &&
      repository.private === false,
    "Public repository enrollment mismatch",
  );
  assert(
    ref === `refs/heads/${repository.default_branch}` &&
      repository.default_branch !== "hexybot/upstream",
    "Run on the default branch",
  );
  assert.match(repository.default_branch, /^[a-z0-9_][a-z0-9_./-]*$/i);
  return repository.default_branch;
}

function parseDepth(raw: string | undefined, fallback: number) {
  if (!raw) return fallback;
  const n = Number(raw);
  assert(positive(n) && n <= 10_000, `Invalid fetch depth: ${raw}`);
  return n;
}

async function run() {
  const env = process.env;
  const git = repository(process.cwd());
  const local = oid(env.GITHUB_SHA ?? "");
  assert(git(["rev-parse", "HEAD"]) === local, "Checkout changed");
  const p = policy(
    JSON.parse(git(["show", `${local}:.hexybot/upstream.json`])),
    env.GITHUB_REPOSITORY_OWNER_ID ?? "",
    env.GITHUB_REPOSITORY_ID ?? "",
  );
  const repo = env.GITHUB_REPOSITORY ?? "";
  const target = destination(
    p,
    JSON.parse(readFileSync(env.GITHUB_EVENT_PATH ?? "", "utf8")).repository,
    repo,
    env.GITHUB_REF ?? "",
    env.GITHUB_EVENT_NAME ?? "",
  );
  const token = env.GH_TOKEN;
  assert(token);
  const out = (key: string, value: string) => {
    if (env.GITHUB_OUTPUT) appendFileSync(env.GITHUB_OUTPUT, `${key}=${value}\n`);
  };
  const api = (suffix: string) =>
    JSON.parse(
      execFileSync("gh", ["api", "--hostname", "github.com", `repos/${p.source}${suffix}`], {
        encoding: "utf8",
        maxBuffer: 16 * 1024 * 1024,
        timeout: 30000,
        stdio: ["ignore", "pipe", "pipe"],
      }),
    );
  const source = api("");
  assert(
    source.id === p.sourceId && source.private === false && source.full_name === p.source,
    "Public source identity changed",
  );
  const url = `https://github.com/${p.source}`;
  const base = oid(git(["show", `${local}:${p.directory}/upstream.sha`]));
  const head = oid(api(`/branches/${p.branch}`).commit.sha);
  const summary = (line: string) => {
    if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, `${line}\n\n`);
  };
  summary(`[Upstream comparison](${url}/compare/${base}...${head}) · ${base} → ${head}`);
  try {
    const report = await investigate(
      "upstream-scan",
      { repo, upstream: p.source, base, head },
      token,
    );
    summary(
      `HexyBot found ${report.evidence.length} commits${report.incomplete ? " (partial report)" : ""}.`,
    );
  } catch (error) {
    if (!(error instanceof Error && error.message === "GitHub response exceeded limit."))
      throw error;
    summary("Partial report. Review the complete Git comparison before adopting changes.");
  }
  let releases = "";
  let current = "";
  let latestStableTag = "";
  let latestStableSha = "";
  if (p.stable) {
    current = `${git(["show", `${local}:${p.directory}/stable.txt`])}\n`;
    releases = stableReleases(
      current,
      fetchReleases(api, { maxPages: 5 }),
      git(["ls-remote", "--tags", `${url}.git`, "refs/tags/v*"]),
    );
    const [tag = "", sha = ""] = (releases.trimEnd().split("\n").at(-1) ?? "").split(" ");
    latestStableTag = tag;
    latestStableSha = sha;
    out("stable-tag", latestStableTag);
    summary(
      `Tracked stable source [${tag}](${url}/releases/tag/${tag}) at ${sha}. This does not establish deployment compatibility.`,
    );
  }
  if (base === head && current === releases) {
    out("status", "up-to-date");
    return summary("Up to date.");
  }
  if (env.PREPARE !== "true") {
    out("status", "changes-available");
    return summary("Changes available. Report only.");
  }
  const branch = "hexybot/upstream";
  const remote = `https://github.com/${repo}.git`;
  const upstreamDepth = parseDepth(env.UPSTREAM_DEPTH, p.upstreamDepth ?? 512);
  const downstreamDepth = parseDepth(env.DOWNSTREAM_DEPTH, p.downstreamDepth ?? 64);
  const tip = (name: string) =>
    git(["ls-remote", "--heads", remote, `refs/heads/${name}`]).split("\t")[0] ?? "";
  const previous = tip(branch);
  git(["fetch", "--no-tags", `--depth=${upstreamDepth}`, `${url}.git`, head]);
  if (previous) git(["fetch", "--no-tags", `--depth=${downstreamDepth}`, remote, oid(previous)]);
  let commit: string | undefined;
  try {
    commit = prepare(process.cwd(), p, local, head, releases, previous || undefined);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const { reason, conflicts, protectedPaths } = classifyErrorReason(message);
    const handoff = buildHandoff({
      source: p.source,
      branch,
      base,
      head,
      reason,
      conflicts,
      protectedPaths,
      ...(latestStableTag ? { stableTag: latestStableTag } : {}),
      detail: message,
    });
    out("status", reason === "conflict" ? "conflict" : "blocked");
    out("handoff", JSON.stringify(handoff));
    summary(`Handoff (${reason}): ${message}`);
    throw error;
  }
  assert(
    tip(target) === local && tip(branch) === previous,
    "Downstream changed during preparation",
  );
  if (commit) {
    out("commit", commit);
    out("status", "prepared");
  } else {
    out("status", "up-to-date");
  }
  if (p.stable && p.stableBranch && latestStableSha && env.PREPARE_STABLE === "true") {
    const stablePrev = tip(p.stableBranch);
    git(["fetch", "--no-tags", `--depth=${upstreamDepth}`, `${url}.git`, oid(latestStableSha)]);
    if (stablePrev) {
      git(["fetch", "--no-tags", `--depth=${downstreamDepth}`, remote, oid(stablePrev)]);
    }
    const stableCommit = prepare(
      process.cwd(),
      p,
      local,
      latestStableSha,
      releases,
      stablePrev || undefined,
    );
    if (stableCommit) {
      out("stable-commit", stableCommit);
      summary(
        `[Stable review branch](https://github.com/${repo}/compare/${target}...${p.stableBranch}?expand=1) · ${latestStableTag} (${latestStableSha.slice(0, 12)})`,
      );
    }
  }
  summary(
    `[Review branch](https://github.com/${repo}/compare/${target}...${branch}?expand=1). Check publication and run downstream compatibility tests before merging.`,
  );
}

async function runPublishPr() {
  const env = process.env;
  const repo = env.GITHUB_REPOSITORY ?? "";
  const owner = repo.split("/")[0] ?? "";
  const base = env.PR_BASE || (env.GITHUB_REF ?? "").replace(/^refs\/heads\//, "");
  const head = env.PR_HEAD || "hexybot/upstream";
  const token = env.PR_TOKEN || env.GH_TOKEN || "";
  assert(repo.includes("/") && owner && base && head, "Missing repository or branch info");
  assert(validBranch(base) && validBranch(head) && base !== head, "Invalid PR branches");
  const title = env.PR_TITLE || `Track upstream changes on ${head}`;
  const body =
    env.PR_BODY ||
    `Automated review PR for \`${head}\` into \`${base}\`. Run compatibility checks before merging.`;
  try {
    const pr = await publishReviewPr({ repo, owner, base, head, title, body, token });
    if (env.GITHUB_OUTPUT) appendFileSync(env.GITHUB_OUTPUT, `pr-url=${pr.url}\n`);
    if (env.GITHUB_STEP_SUMMARY) {
      appendFileSync(env.GITHUB_STEP_SUMMARY, `Review PR ${pr.action}: ${pr.url}\n\n`);
    }
  } catch (error) {
    if (env.PR_FALLBACK === "summary" && error instanceof Error && /403/.test(error.message)) {
      if (env.GITHUB_STEP_SUMMARY) {
        appendFileSync(
          env.GITHUB_STEP_SUMMARY,
          `PR creation skipped (403). Open manually: https://github.com/${repo}/compare/${base}...${head}?expand=1\n\n`,
        );
      }
      return;
    }
    throw error;
  }
}

if (import.meta.main) {
  if (process.argv[2] === "publish-pr") await runPublishPr();
  else await run();
}
