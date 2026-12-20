import { snapshot } from "../core.ts";

const api = "https://api.github.com";
const cap = 100;
type Config = { repo: string; upstream?: string; base?: string; head?: string };

function parseConfig(value: unknown): Config {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("Invalid maintenance config.");
  const c = value as Record<string, unknown>;
  const repo = (v: unknown) =>
    typeof v === "string" &&
    !v.split("/").some((part) => part === "." || part === "..") &&
    /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(v);
  if (
    !repo(c.repo) ||
    (c.upstream !== undefined && !repo(c.upstream)) ||
    [c.base, c.head].some(
      (v) =>
        v !== undefined &&
        (typeof v !== "string" || !/^[A-Za-z0-9_-][A-Za-z0-9_.-]*$/.test(v) || v.includes("..")),
    )
  )
    throw new Error("Invalid maintenance config.");
  return c as Config;
}

export async function fetchGitHubJson(
  path: string,
  token: string,
  request: typeof fetch = fetch,
  maxBytes = 2_000_000,
) {
  const response = await request(api + path, {
    headers: {
      Accept: "application/vnd.github+json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      "X-GitHub-Api-Version": "2022-11-28",
    },
    redirect: "error",
    signal: AbortSignal.timeout(15000),
  });
  if (response.status !== 200 || !response.body) throw new Error("GitHub API request failed.");
  const reader = response.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let size = 0;
  const chunks: string[] = [];
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) throw new Error("GitHub response exceeded limit.");
      chunks.push(decoder.decode(value, { stream: true }));
    }
    chunks.push(decoder.decode());
  } finally {
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
  return {
    data: JSON.parse(chunks.join("")) as unknown,
    more: /;\s*rel\s*=\s*"next"/i.test(response.headers.get("link") ?? ""),
  };
}
const get = fetchGitHubJson;
const enc = encodeURIComponent;
function rows(data: unknown): Record<string, unknown>[] {
  return Array.isArray(data)
    ? data.filter((x): x is Record<string, unknown> => !!x && typeof x === "object")
    : [];
}
function str(v: unknown): string {
  return typeof v === "string" ? v.slice(0, 300) : Number.isSafeInteger(v) ? String(v) : "unknown";
}

export async function investigate(
  task: string,
  config: unknown,
  token: string,
  request: typeof fetch = fetch,
): Promise<{ summary: string; evidence: string[]; incomplete: boolean }> {
  if (
    !/^(ci|dependencies|security|upstream-scan)$/.test(task) ||
    typeof token !== "string" ||
    !token
  )
    throw new Error("Invalid maintenance request.");
  const c = parseConfig(config);
  const root = `/repos/${c.repo.split("/").map(enc).join("/")}`;
  let path: string;
  let label: string;
  let select: (row: Record<string, unknown>) => string;
  if (task === "ci") {
    path = `${root}/actions/runs?per_page=${cap}`;
    label = "workflow_runs";
    select = (r) =>
      `Run ${str(r.name)} #${str(r.run_number)}: ${str(r.conclusion)} (id ${str(r.id)})`;
  } else if (task === "dependencies") {
    path = `${root}/pulls?state=open&per_page=${cap}`;
    label = "pulls";
    select = (r) => `PR #${str(r.number)} ${str(r.title)}: ${str(r.mergeable_state)}`;
  } else if (task === "security") {
    path = `${root}/dependabot/alerts?state=open&per_page=${cap}`;
    label = "alerts";
    select = (r) => {
      const d = r.dependency as Record<string, unknown> | undefined;
      const p = d?.package as Record<string, unknown> | undefined;
      const a = r.security_advisory as Record<string, unknown> | undefined;
      return `Alert ${str(r.number)} ${str(a?.ghsa_id)} ${str(p?.name)} severity ${str(a?.severity)} state ${str(r.state)}`;
    };
  } else {
    if (!c.upstream || !c.base) throw new Error("Upstream repository is required.");
    path = `/repos/${c.upstream.split("/").map(enc).join("/")}/compare/${enc(c.base)}...${enc(c.head ?? "main")}?per_page=100`;
    label = "commits";
    select = (r) =>
      `Commit ${str(r.sha).slice(0, 12)} ${str((r.commit as Record<string, unknown> | undefined)?.message)}`;
  }
  const { data, more } = await get(path, token, request);
  const container =
    task === "ci" && data && typeof data === "object"
      ? (data as Record<string, unknown>)[label]
      : task === "upstream-scan" && data && typeof data === "object"
        ? (data as Record<string, unknown>)[label]
        : data;
  if (!Array.isArray(container)) throw new Error("Missing GitHub report rows.");
  let incomplete =
    more ||
    container.length >= cap ||
    Number((data as { total_commits?: number }).total_commits) > container.length;
  let items = rows(container.slice(0, cap));
  if (items.length !== Math.min(cap, container.length)) throw new Error("Malformed GitHub report.");
  if (task === "ci")
    items = items.filter((r) =>
      ["failure", "timed_out", "action_required", "startup_failure"].includes(String(r.conclusion)),
    );
  if (task === "dependencies") {
    const blocked = [];
    let remaining = 10;
    for (const item of items) {
      const bot = (r: Record<string, unknown>) => {
        const u = r.user as Record<string, unknown> | undefined;
        return u?.login === "dependabot[bot]" && u.type === "Bot";
      };
      if (!bot(item) || !Number.isSafeInteger(item.number)) continue;
      let pr = item;
      if (!pr.mergeable_state) {
        if (!remaining--) {
          incomplete = true;
          break;
        }
        const detail = await get(`${root}/pulls/${pr.number}`, token, request);
        pr = detail.data as Record<string, unknown>;
        if (!bot(pr) || pr.number !== item.number) throw new Error("PR identity changed.");
      }
      if (!pr.mergeable_state || pr.mergeable_state === "unknown") incomplete = true;
      if (["blocked", "dirty", "behind", "unstable"].includes(String(pr.mergeable_state)))
        blocked.push(pr);
    }
    items = blocked;
  }
  const evidence = items.map(select);
  return {
    summary: [
      `${items.length} ${task} item(s) returned${incomplete ? " (partial)" : ""}.`,
      ...evidence.slice(0, 3),
    ].join(" "),
    evidence,
    incomplete,
  };
}

export async function upstreamPatch(
  source: { repo: string; base: string; head: string },
  request: typeof fetch = fetch,
) {
  const { repo, base, head } = source;
  parseConfig({ repo, base, head });
  if (![base, head].every((ref) => /^[a-f0-9]{40}$/.test(ref)))
    throw new Error("Pin both upstream revisions.");
  const { data, more } = await get(`/repos/${repo}/compare/${base}...${head}`, "", request);
  const result = data as Record<string, unknown>;
  if (
    more ||
    result.status !== "ahead" ||
    !Array.isArray(result.files) ||
    !result.files.length ||
    result.files.length > 8
  )
    throw new Error("Select a small forward change.");
  const selected = snapshot(
    result.files.map((f) => ({
      path: f.filename,
      previousPath: f.previous_filename,
      patch: f.patch,
      additions: f.additions,
      deletions: f.deletions,
    })),
  );
  if (!selected.files.length || selected.skipped.length || selected.bytes > 3000)
    throw new Error("Incomplete upstream patch.");
  return JSON.stringify({ source, files: selected.files });
}
