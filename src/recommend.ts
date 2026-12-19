import { execFileSync } from "node:child_process";
import type { DatabaseSync } from "node:sqlite";
import { parse } from "yaml";
import { digest } from "./core.ts";
import { object, positiveId, Rest, sameName } from "./github/rest.ts";

function check(value: unknown): asserts value {
  if (!value) throw Error("Invalid or stale recommendation input.");
}

const lessons = {
  review: [
    "Review rule",
    "Propose a scoped review rule for the repeated request.",
    "Replay past positives and clean controls before enabling it.",
  ],
  setup: [
    "Setup friction",
    "Add the missing setup step to the onboarding guide.",
    "Repeat setup in a clean checkout.",
  ],
  ci: [
    "Repeated CI failure",
    "Add the failing step to local verification.",
    "Compare local and CI results on the same revision.",
  ],
  repair: [
    "Repeated repair",
    "Propose a reusable engineering recipe.",
    "Dry-run the recipe on a synthetic case and review its permissions.",
  ],
  bug: [
    "Exploratory discovery",
    "Convert the recorded persona journey into a regression test.",
    "Replay the same steps on the broken and repaired revisions.",
  ],
  triage: [
    "Recurring issue",
    "Document the common reproduction and acceptance criteria.",
    "Confirm the reproduction against each linked issue.",
  ],
} as const;
type Kind = keyof typeof lessons;
function path(v: unknown): asserts v is string {
  check(
    typeof v === "string" &&
      /^[a-zA-Z0-9_.-][a-zA-Z0-9_./-]{0,149}$/.test(v) &&
      !v.split("/").some((p) => p === ".." || p === ".") &&
      !v.includes("//"),
  );
}
export function policy(input: unknown) {
  const {
    repo,
    repoId,
    rules = [],
    events = [],
    confidence = "medium",
    maintenance,
  } = object(input);
  check(
    typeof repo === "string" &&
      /^[\w-]+\/[\w.-]+$/.test(repo) &&
      !repo.endsWith("/.") &&
      !repo.endsWith("/..") &&
      positiveId(repoId),
  );
  check(
    Array.isArray(rules) &&
      rules.length <= 25 &&
      Array.isArray(events) &&
      events.length <= 500 &&
      (confidence === "high" || confidence === "medium"),
  );
  const scopes = rules.map((r) => {
    const { scope, require: file } = object(r);
    path(scope);
    path(file);
    check(scope.endsWith("/") && !file.endsWith("/"));
    return { scope, file };
  });
  const groups = new Map<string, { kind: Kind; ids: Set<number> }>();
  for (const event of events) {
    const { kind, id, topic = "general" } = object(event);
    check(
      typeof kind === "string" &&
        Object.hasOwn(lessons, kind) &&
        positiveId(id) &&
        typeof topic === "string" &&
        /^[a-z0-9-]{1,40}$/.test(topic),
    );
    const key = kind + (topic === "general" ? "" : `-${topic}`);
    const group = groups.get(key) ?? { kind: kind as Kind, ids: new Set<number>() };
    group.ids.add(id);
    groups.set(key, group);
  }
  check(groups.size <= 30);
  return {
    repo,
    repoId,
    scopes,
    groups,
    confidence,
    maintenance,
    tenant: digest([repo.toLowerCase(), repoId]),
  };
}
type Policy = ReturnType<typeof policy>;
type Item = {
  id: string;
  title: string;
  evidence: string;
  fix: string;
  verify: string;
  impact: "high" | "medium";
  effort: "small" | "medium";
  confidence: "high" | "medium";
  status: string;
};
export type Report = {
  tenant: string;
  head: string;
  open: Item[];
  scores: Record<string, number | null>;
  score: number | null;
  gaps: string[];
  observations: string[];
  resolved: string[];
  delta: number | null;
  findings: string[];
  checked: string[];
};
export function audit(c: Policy, head: string, files: Map<string, string>): Report {
  const open: Item[] = [],
    checked: string[] = [],
    gaps: string[] = [],
    observations: string[] = [];
  const scores: Report["scores"] = {};
  const paths = [...files.keys()];
  function rule(
    category: string,
    id: string,
    pass: boolean | null,
    title: string,
    evidence: string,
    fix: string,
    verify: string,
    high = false,
    heuristic = false,
  ) {
    if (pass === null) {
      gaps.push(title);
      scores[category] = null;
      return;
    }
    if (pass) checked.push(id);
    if (scores[category] !== null) scores[category] = pass ? (scores[category] ?? 100) : 0;
    if (!pass)
      open.push({
        id,
        title,
        evidence,
        fix,
        verify,
        impact: high ? "high" : "medium",
        effort: heuristic ? "medium" : "small",
        confidence: heuristic ? "medium" : "high",
        status: "new",
      });
  }
  const guide = files.get("AGENTS.md");
  rule(
    "instructions",
    "instructions",
    !!guide?.trim(),
    "Agent instructions",
    "No nonempty root AGENTS.md.",
    "Describe setup, verification and write boundaries.",
    "Check the instructions from a clean checkout.",
  );
  rule(
    "documentation",
    "docs",
    !!files.get("README.md")?.trim(),
    "Getting started",
    "No nonempty root README.md.",
    "Document a minimal setup and first run.",
    "Repeat the first run in a clean checkout.",
  );
  let scripts: Record<string, unknown> | undefined;
  if (files.has("package.json")) {
    try {
      scripts = object(object(JSON.parse(files.get("package.json") ?? "")).scripts ?? {});
    } catch {
      gaps.push("Unreadable root package scripts.");
    }
  }
  const has = (name: string) => typeof scripts?.[name] === "string" && !!scripts[name].trim();
  const line = guide
    ?.split("\n")
    .findIndex((row) => [...row.matchAll(/`npm run ([\w:.-]+)`/g)].some((m) => !has(m[1] ?? "")));
  rule(
    "guidance",
    "commands",
    scripts && line !== undefined && guide && /`npm run [\w:.-]+`/.test(guide) ? line < 0 : null,
    "Check documented npm scripts",
    `AGENTS.md:${(line ?? 0) + 1} references a script absent from root package.json.`,
    "Correct the command or document its workspace.",
    "Match the documented script to the intended manifest and run it in isolation.",
    true,
    true,
  );
  rule(
    "testing",
    "test",
    scripts ? has("test") || has("check") : null,
    "Verification script",
    "Root package.json has neither a test nor a check script.",
    "Expose the project's verification command.",
    "Run the script with a seeded failure and a passing control.",
    true,
  );
  rule(
    "dependencies",
    "lock",
    files.has("package.json")
      ? [
          "package-lock.json",
          "npm-shrinkwrap.json",
          "bun.lock",
          "bun.lockb",
          "pnpm-lock.yaml",
          "yarn.lock",
        ].some((p) => files.has(p))
      : null,
    "Dependency lock",
    "No recognized Node lockfile at the root.",
    "Review whether to commit a lockfile.",
    "Try a frozen install on a clean checkout.",
    false,
    true,
  );
  const workflows = paths.filter((p) => /^\.github\/workflows\/[^/]+\.ya?ml$/.test(p));
  rule(
    "automation",
    "ci",
    !!workflows.length,
    "Continuous integration",
    "No GitHub workflow detected.",
    "Check external CI or add a reusable verification workflow.",
    "Confirm a failing change is reported.",
    false,
    true,
  );
  let permissions: boolean | null = null;
  if (workflows.length) {
    try {
      permissions = workflows.every((name) => {
        const workflow = object(parse(files.get(name) ?? "", { maxAliasCount: 0 }));
        const jobs = Object.values(object(workflow.jobs));
        check(jobs.length);
        return (
          workflow.permissions !== "write-all" &&
          jobs.every((job) => object(job).permissions !== "write-all")
        );
      });
    } catch {
      gaps.push("Workflow permissions could not be parsed.");
    }
  }
  rule(
    "security",
    "permissions",
    permissions,
    "Broad workflow permissions",
    "A workflow declares write-all.",
    "Restrict permissions to those required by each job.",
    "Review the effective token permissions and rerun CI.",
    true,
  );
  for (const { scope, file } of c.scopes) {
    const id = `rule-${digest([scope, file]).slice(0, 12)}`;
    if (!Object.hasOwn(scores, id))
      rule(
        id,
        id,
        !paths.some((p) => p.startsWith(scope)) || files.has(file),
        "Required companion file",
        `${scope} exists without ${file}.`,
        `Add ${file} or review the path rule.`,
        "Repeat the scoped check.",
      );
  }
  for (const [key, { kind, ids }] of c.groups) {
    const [title, fix, verify] = lessons[kind];
    const evidence = `${ids.size} distinct ${key} reports (IDs ${[...ids].slice(0, 5).join(", ")}).`;
    observations.push(evidence);
    if (ids.size >= (kind === "bug" ? 1 : 3))
      open.push({
        id: `learn-${key}`,
        title,
        evidence,
        fix,
        verify,
        impact: "medium",
        effort: "medium",
        confidence: "medium",
        status: "new",
      });
  }
  if (c.maintenance !== undefined) {
    const { repoId, evidence, incomplete, task } = object(c.maintenance);
    check(
      repoId === c.repoId &&
        typeof task === "string" &&
        ["ci", "dependencies", "security", "upstream-scan"].includes(task) &&
        Array.isArray(evidence) &&
        evidence.length <= 100 &&
        typeof incomplete === "boolean",
    );
    if (incomplete) gaps.push("Partial maintenance inspection.");
    else if (!evidence.length) checked.push(`maintenance-${task}`);
    if (evidence.length)
      open.push({
        id: `maintenance-${task}`,
        title: "Maintenance follow-up",
        evidence: `${evidence.length} supplied ${task} rows.`,
        fix: "Triage the source report and assign a follow-up.",
        verify: "Repeat the inspection after remediation.",
        impact: "medium",
        effort: "medium",
        confidence: "medium",
        status: "new",
      });
  }
  const values = Object.values(scores).filter((x): x is number => x !== null);
  const score = values.length
    ? Math.round(values.reduce((a, b) => a + b, 0) / values.length)
    : null;
  return {
    tenant: c.tenant,
    head,
    findings: [],
    open: open
      .filter((x) => c.confidence !== "high" || x.confidence === "high")
      .sort((a, b) => a.impact.localeCompare(b.impact) || a.id.localeCompare(b.id)),
    scores,
    score,
    gaps,
    observations,
    checked,
    resolved: [],
    delta: null,
  };
}

export function compare(base: Report, next: Report): Report {
  check(base.tenant === next.tenant);
  const passed = base.open.filter(
    (x) => next.checked.includes(x.id) && !next.open.some((y) => y.id === x.id),
  );
  const known = (r: Report) =>
    Object.keys(r.scores)
      .filter((k) => r.scores[k] !== null)
      .sort()
      .join(",");
  return {
    ...next,
    open: next.open.map((x) => ({
      ...x,
      status: base.open.some((y) => y.id === x.id) ? "outstanding" : "new",
    })),
    resolved: passed.map((x) => x.id),
    delta:
      known(base) === known(next) && base.score !== null && next.score !== null
        ? next.score - base.score
        : null,
  };
}

type State = {
  recorded: number;
  opened: Record<string, { at: number; status: string }>;
  events: { key: string; kind: Kind; id: number; at: number }[];
  latest?: Report;
  active: string[];
  closed: string[];
  muted: Record<string, number>;
  changes: { at: number; id: string }[];
  claims: string[];
};
const week = 7 * 86400000;
export function history(db: DatabaseSync, c: Policy, now = Date.now()) {
  db.exec(
    "CREATE TABLE IF NOT EXISTS recommendations (tenant TEXT PRIMARY KEY, state TEXT NOT NULL)",
  );
  function update<T>(fn: (s: State) => T) {
    db.exec("BEGIN IMMEDIATE");
    try {
      const row = db.prepare("SELECT state FROM recommendations WHERE tenant=?").get(c.tenant);
      const s: State = row
        ? JSON.parse(String(row.state))
        : {
            events: [],
            recorded: 0,
            opened: {},
            active: [],
            closed: [],
            muted: {},
            changes: [],
            claims: [],
          };
      s.events = s.events.filter((e) => now - e.at < 30 * 86400000);
      const value = fn(s);
      db.prepare("INSERT OR REPLACE INTO recommendations VALUES (?,?)").run(
        c.tenant,
        JSON.stringify(s),
      );
      db.exec("COMMIT");
      return value;
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }
  function visible(s: State) {
    check(s.latest);
    return { ...s.latest, open: s.latest.open.filter((x) => (s.muted[x.id] ?? 0) <= now) };
  }
  return {
    c,
    observe(packet: unknown) {
      const { repoId, events } = object(packet);
      check(repoId === c.repoId && Array.isArray(events) && events.length);
      const incoming = policy({ repo: c.repo, repoId, events });
      return update((s) => {
        for (const [key, { kind, ids }] of incoming.groups) {
          for (const id of ids) {
            if (!s.events.some((e) => e.key === key && e.id === id))
              s.events.push({ key, kind, id, at: now });
          }
        }
        s.events = s.events.slice(-500);
        check(new Set(s.events.map((e) => e.key)).size <= 30);
        return { retained: s.events.length };
      });
    },
    withEvents() {
      return update((s) => {
        const groups = structuredClone(c.groups);
        for (const { key, kind, id } of s.events) {
          const group = groups.get(key) ?? { kind, ids: new Set<number>() };
          group.ids.add(id);
          groups.set(key, group);
        }
        return { ...c, groups };
      });
    },
    record(report: Report) {
      check(report.tenant === c.tenant);
      return update((s) => {
        const result = s.latest ? compare(s.latest, report) : structuredClone(report);
        result.resolved = s.active.filter((id) => report.checked.includes(id));
        for (const id of result.resolved) {
          delete s.muted[id];
          s.claims = s.claims.filter((key) => key !== id);
          s.closed.push(id);
          s.changes.push({ at: now, id });
        }
        s.changes = s.changes.filter((x) => now - x.at < week);
        s.active = s.active.filter((id) => !result.resolved.includes(id));
        for (const x of result.open) {
          x.status = s.active.includes(x.id)
            ? "outstanding"
            : s.closed.includes(x.id)
              ? "regressed"
              : "new";
          if (!s.active.includes(x.id)) {
            s.active.push(x.id);
            s.opened[x.id] = { at: now, status: x.status };
          }
        }
        s.closed = [...new Set(s.closed)].slice(-500);
        s.recorded = now;
        s.latest = result;
        return visible(s);
      });
    },
    decide(id: string, action: "dismiss" | "snooze" | "restore") {
      return update((s) => {
        check(s.latest?.open.some((x) => x.id === id));
        s.muted[id] =
          action === "restore" ? 0 : action === "dismiss" ? Number.MAX_SAFE_INTEGER : now + week;
        return visible(s);
      });
    },
    weekly() {
      return update((s) => {
        const r = visible(s);
        return {
          ...r,
          delta: null,
          gaps:
            now - s.recorded >= week ? [...r.gaps, "Last scan is at least a week old."] : r.gaps,
          open: r.open.map((x) => {
            const start = s.opened[x.id];
            return { ...x, status: start && now - start.at < week ? start.status : "outstanding" };
          }),
          resolved: [
            ...new Set(
              s.changes
                .filter((x) => now - x.at < week && !s.active.includes(x.id))
                .map((x) => x.id),
            ),
          ],
        };
      });
    },
    claim(report: Report, item: Item) {
      update((s) => {
        const key = item.id;
        const latest = visible(s);
        check(
          latest.head === report.head &&
            latest.open.some((x) => x.id === item.id && x.evidence === item.evidence) &&
            !s.claims.includes(key),
        );
        s.claims.push(key);
      });
    },
  };
}

export async function publish(
  log: ReturnType<typeof history>,
  report: Report,
  id: string,
  token: string,
  request: typeof fetch = fetch,
) {
  const { repo, repoId, tenant } = log.c;
  const item = report.open.find((x) => x.id === id);
  check(token && item && report.tenant === tenant);
  const api = new Rest(token, request);
  const root = `/repos/${repo}`;
  const metadata = object((await api.json(root)).data);
  check(
    metadata.id === repoId &&
      sameName(metadata.full_name, repo) &&
      typeof metadata.default_branch === "string",
  );
  const branch = encodeURIComponent(metadata.default_branch);
  check(object((await api.json(`${root}/commits/${branch}`)).data).sha === report.head);
  const payload = {
    title: `Recommendation: ${item.title}`,
    body: [
      item.evidence,
      item.fix,
      `Verification: ${item.verify}`,
      `Revision: ${report.head}`,
    ].join("\n\n"),
  };
  log.claim(report, item);
  const number = object((await api.json(`${root}/issues`, payload)).data).number;
  check(positiveId(number));
  const saved = object((await api.json(`${root}/issues/${number}`)).data);
  check(
    saved.number === number &&
      saved.title === payload.title &&
      saved.body === payload.body &&
      !saved.pull_request,
  );
  return number;
}

export function markdown(r: Report) {
  return [
    `## Repository readiness · ${r.score ?? "unknown"}/100${r.delta === null ? "" : ` (change ${r.delta})`}`,
    r.head,
    Object.entries(r.scores)
      .map(([k, v]) => `${k} ${v ?? "unknown"}`)
      .join(" · "),
    ...(r.findings.length ? ["### Findings"] : []),
    ...r.findings.map((x) => `- ${x}`),
    "### Recommendations",
    ...(r.open.length ? [] : ["No visible recommendations."]),
    ...r.open.map(
      (x) =>
        `- **${x.title}** (${x.status}, ${x.impact} impact, ${x.effort} effort, ${x.confidence} confidence) · ${x.id}\n  ${x.evidence} ${x.fix} Verify: ${x.verify}`,
    ),
    `Resolved: ${r.resolved.join(", ") || "none"}`,
    ...(r.observations.length ? ["### Observations"] : []),
    ...r.observations.map((x) => `- ${x}`),
    ...(r.gaps.length ? ["### Verification gaps"] : []),
    ...r.gaps.map((x) => `- ${x}`),
  ].join("\n\n");
}

export function scan(c: Policy, sha: string) {
  check(/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/.test(sha));
  const git = (args: string[]) =>
    execFileSync("git", args, {
      encoding: "utf8",
      maxBuffer: 2000000,
      timeout: 5000,
      stdio: "pipe",
      env: { ...process.env, GIT_NO_LAZY_FETCH: "1", GIT_NO_REPLACE_OBJECTS: "1" },
    });
  check(git(["rev-parse", "--verify", `${sha}^{commit}`]).trim() === sha);
  const files = new Map<string, string>();
  let bytes = 0,
    reads = 0;
  for (const row of git(["ls-tree", "--full-tree", "-rz", sha]).split("\0")) {
    const match = /^100(?:644|755) blob ([a-f0-9]+)\t(.+)$/s.exec(row);
    if (!match?.[1] || !match[2]) continue;
    const name = match[2];
    let text = "";
    if (
      ["AGENTS.md", "package.json", "README.md"].includes(name) ||
      /^\.github\/workflows\/[^/]+\.ya?ml$/.test(name)
    ) {
      check(++reads <= 100);
      text = git(["cat-file", "blob", match[1]]);
      bytes += Buffer.byteLength(text);
      check(bytes <= 2000000);
    }
    files.set(name, text);
  }
  return audit(c, sha, files);
}
