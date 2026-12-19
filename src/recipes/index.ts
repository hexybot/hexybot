import { repoPattern } from "../automation/review-setup.ts";
import { riskyText, unsafeChar } from "../core.ts";
import { object, requireValue as ok, positiveId } from "../github/rest.ts";

export const catalog = {
  ci: {
    name: "CI doctor",
    match: /\b(ci|failed checks?|failing builds?)\b/i,
    uses: ["jobs"],
    description: "Locate failed jobs and steps for investigation.",
  },
  flaky: {
    name: "Flaky tests",
    match: /\bflak(y|iness|es)\b/i,
    uses: ["tests"],
    description: "Find tests that passed and failed on the same commit.",
  },
  review: {
    name: "Review coverage",
    match: /\b(review|coverage|test gaps?)\b/i,
    uses: ["changes"],
    description: "Flag changed source files without a matching test change.",
  },
  docs: {
    name: "Documentation drift",
    match: /\b(docs?|documentation)\b/i,
    uses: ["changes", "docs"],
    description: "Locate references to removed names in Markdown.",
  },
  stale: {
    name: "Stale work",
    match: /\b(stale|inactive|idle|nudges?)\b/i,
    uses: ["pulls", "issues"],
    description: "Find inactive issues and PRs, including stack dependencies.",
  },
  updates: {
    name: "Dependency inbox",
    match: /\b(dependabot|renovate|dependenc(y|ies)|package updates?)\b/i,
    uses: ["pulls"],
    description: "Group Dependabot and Renovate PRs for review.",
  },
  release: {
    name: "Release draft",
    match: /\b(releases?|changelogs?)\b/i,
    uses: ["pulls"],
    description: "Group recently merged PRs by category.",
  },
  branches: {
    name: "Merged branches",
    match: /\b(branch(es)?|cleanup)\b/i,
    uses: ["pulls", "branches"],
    description: "Check branch tips, protection and open PRs before cleanup.",
  },
  wip: {
    name: "Work in progress",
    match: /\b(wip|work in progress|unfinished)\b/i,
    uses: ["pulls"],
    description: "Spot draft PRs and explicit hold markers.",
  },
  errors: {
    name: "Production errors",
    match:
      /\b(errors?|crash(?:es|ed|ing|lytics)?|anrs?|incidents?|sentry|rustrak|rustrack|glitchtip|datadog|bugsink|testflight|google play|cloudflare|trigger[.-]dev)\b/i,
    uses: ["errors", "commits"],
    description: "Triage runtime incidents and correlate paths with the deployed commit.",
  },
  support: {
    name: "Support intake",
    match: /\b(support|helpdesk|tickets?)\b/i,
    uses: ["tickets"],
    description: "Combine matching reports into private issue drafts.",
  },
  weekly: {
    name: "Maintainer digest",
    match: /\b(weekly|digest|briefing|standup)\b/i,
    uses: ["pulls", "issues"],
    description: "Count recent merges and open work.",
  },
};
export type Recipe = keyof typeof catalog;
const keys = Object.keys(catalog) as Recipe[];
export function propose(text: string) {
  ok(text.length <= 500);
  return keys.filter((k) => catalog[k].match.test(text));
}
export function configure(input: unknown) {
  const c = object(input);
  ok(
    Object.keys(c).every((k) =>
      ["repo", "repoId", "recipes", "days", "staleDays", "exclude", "maxReads", "notify"].includes(
        k,
      ),
    ),
  );
  const {
    repo,
    repoId,
    recipes,
    days = 7,
    staleDays = 14,
    exclude = ["pinned", "keep", "security", "blocked"],
    maxReads = 20,
    notify = "off",
  } = c;
  ok(
    typeof repo === "string" && repo.length <= 150 && repoPattern.test(repo) && positiveId(repoId),
  );
  ok(
    Array.isArray(recipes) &&
      recipes.length &&
      recipes.length <= keys.length &&
      new Set(recipes).size === recipes.length &&
      recipes.every((k) => keys.includes(k)),
  );
  ok(
    positiveId(days) &&
      days <= 90 &&
      positiveId(staleDays) &&
      staleDays <= 365 &&
      positiveId(maxReads) &&
      maxReads <= 50,
  );
  ok(
    Array.isArray(exclude) &&
      exclude.length <= 30 &&
      exclude.every(
        (x) =>
          typeof x === "string" &&
          x.trim() &&
          x.length <= 64 &&
          !unsafeChar.test(x) &&
          !riskyText.test(x),
      ),
  );
  ok(notify === "off" || notify === "attention" || notify === "digest");
  return {
    repo,
    repoId,
    recipes: recipes as Recipe[],
    days,
    staleDays,
    exclude: exclude as string[],
    maxReads,
    notify,
  };
}
export type Config = ReturnType<typeof configure>;
export function workInProgress(title: string, commits: string[]) {
  const pattern =
    /\b(?:wip|work[\s-]+in[\s-]+progress|do[\s-]+not[\s-]+merge)\b|🚧|:construction:/i;
  return [title, ...commits].some((x) => pattern.test(x));
}
const day = 86400000;
function str(x: unknown) {
  ok(
    typeof x === "string" &&
      x.trim() &&
      x.length <= 240 &&
      !riskyText.test(x) &&
      !unsafeChar.test(x),
  );
  return x;
}
function list(x: unknown): string[] {
  ok(Array.isArray(x) && x.length <= 100);
  return x.map(str);
}
function revision(x: unknown) {
  ok(typeof x === "string" && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(x));
  return x;
}
function incidentLabel(value: unknown) {
  const label = str(value);
  ok(/^[a-z0-9][a-z0-9.-]{0,63}$/.test(label));
  return label;
}
function incidentReference(value: unknown) {
  if (positiveId(value)) return String(value);
  const reference = str(value);
  ok(/^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/.test(reference));
  return reference;
}
function correlateIncident(commits: Map<string, Set<string>>, release: string, paths: string[]) {
  const changed = commits.get(release);
  return paths.some((path) => changed?.has(path))
    ? `inspect overlapping paths at ${release.slice(0, 12)}`
    : "no matching commit evidence";
}
function timestamp(x: unknown) {
  ok(typeof x === "string" && Number.isFinite(Date.parse(x)));
  return Date.parse(x);
}
function numbers(rows: Record<string, unknown>[]) {
  return rows
    .map((r) => {
      ok(positiveId(r.number));
      return `#${r.number}`;
    })
    .join(", ");
}
function labels(row: Record<string, unknown>) {
  ok(Array.isArray(row.labels));
  return row.labels.map((l) => str(object(l).name).toLowerCase());
}
function group<K, V>(map: Map<K, V[]>, key: K, value: V) {
  const bucket = map.get(key) ?? [];
  bucket.push(value);
  map.set(key, bucket);
}
type Data = Record<string, unknown>;
function analyze(id: Recipe, c: Config, data: Data, now: number) {
  const rows = (name: string) => {
    const x = data[name];
    ok(Array.isArray(x) && x.length <= 1000);
    return x.map(object);
  };
  const pulls = catalog[id].uses.includes("pulls") ? rows("pulls") : [];
  for (const p of pulls) {
    ok(positiveId(p.number) && (p.state === "open" || p.state === "closed"));
    const base = object(p.base);
    if (base.repo !== undefined) ok(object(base.repo).id === c.repoId);
  }
  const open = pulls.filter((p) => p.state === "open");
  const issues = () =>
    rows("issues").filter((p) => {
      ok(positiveId(p.number) && (p.state === "open" || p.state === "closed"));
      return !p.pull_request && p.state === "open";
    });
  const merged = () => {
    const base = str(data.defaultBranch);
    return pulls.filter(
      (p) =>
        p.state === "closed" &&
        p.merged_at &&
        object(p.base).ref === base &&
        timestamp(p.merged_at) >= now - c.days * day &&
        timestamp(p.merged_at) <= now,
    );
  };
  const items: string[] = [];
  let totals: { merged: number; pulls: number; issues: number } | undefined;
  switch (id) {
    case "weekly":
      totals = { merged: merged().length, pulls: open.length, issues: issues().length };
      items.push(
        `${totals.merged} merged in ${c.days} days · ${totals.pulls} open PRs · ${totals.issues} open issues`,
      );
      break;
    case "release": {
      const groups = new Map<string, string[]>();
      for (const p of merged()) {
        const title = str(p.title);
        const tags = labels(p);
        const category =
          tags.includes("breaking") || /^[\w-]+(?:\([^)]*\))?!:/.test(title)
            ? "Breaking changes"
            : tags.includes("bug") || /^fix\b/i.test(title)
              ? "Fixes"
              : tags.includes("enhancement") || /^feat\b/i.test(title)
                ? "Features"
                : tags.includes("dependencies")
                  ? "Dependencies"
                  : "Other";
        group(groups, category, `${title} (${numbers([p])})`);
      }
      for (const [category, titles] of groups)
        for (const title of titles) items.push(`${category} · ${title}`);
      break;
    }
    case "updates": {
      const groups = new Map<string, Data[]>();
      for (const p of open) {
        const bot = object(p.user);
        if (
          bot.type !== "Bot" ||
          !(
            (bot.id === 49699333 && bot.login === "dependabot[bot]") ||
            (bot.id === 29139614 && bot.login === "renovate[bot]")
          )
        )
          continue;
        const tags = labels(p);
        group(
          groups,
          tags.includes("security")
            ? "Security review"
            : tags.includes("major")
              ? "Major updates"
              : "Dependency updates",
          p,
        );
      }
      for (const [key, value] of groups) items.push(`${key} · ${numbers(value)}`);
      break;
    }
    case "stale": {
      for (const [kind, entries] of [
        ["PR", open],
        ["Issue", issues()],
      ] as const) {
        for (const p of entries) {
          const age = Math.floor((now - timestamp(p.updated_at)) / day);
          if (
            age < c.staleDays ||
            p.draft ||
            labels(p).some((l) => c.exclude.some((e) => l === e.toLowerCase()))
          )
            continue;
          const children =
            kind === "PR" && object(object(p.head).repo ?? {}).id === c.repoId
              ? open.filter((x) => x !== p && object(x.base).ref === object(p.head).ref)
              : [];
          items.push(
            `${kind} ${numbers([p])} · idle ${age} days${children.length ? ` · supports ${numbers(children)}` : ""}`,
          );
        }
      }
      break;
    }
    case "branches": {
      const base = str(data.defaultBranch);
      const branches = rows("branches");
      ok(new Set(branches.map((b) => str(b.name))).size === branches.length);
      const held = new Set(open.flatMap((p) => [str(object(p.base).ref), str(object(p.head).ref)]));
      for (const p of merged()) {
        const head = object(p.head);
        if (!head.repo || object(head.repo).id !== c.repoId) continue;
        const ref = str(head.ref);
        const match = branches.find((b) => b.name === ref);
        if (
          ref !== base &&
          !held.has(ref) &&
          match?.protected === false &&
          revision(object(match.commit).sha) === revision(head.sha)
        )
          items.push(
            `${numbers([p])} · inspect ${ref} at ${String(head.sha).slice(0, 12)} before deletion`,
          );
      }
      break;
    }
    case "wip":
      for (const p of open)
        if (p.draft === true || workInProgress(str(p.title), list(p.messages ?? [])))
          items.push(`Hold ${numbers([p])} · ${p.draft ? "draft" : "WIP marker"}`);
      break;
    case "ci":
      for (const j of rows("jobs")) {
        if (
          !["failure", "timed_out", "action_required", "startup_failure"].includes(
            String(j.conclusion),
          )
        )
          continue;
        ok(positiveId(j.run_id) && Array.isArray(j.steps));
        const failed = j.steps
          .map(object)
          .find((s) => s.conclusion === "failure" || s.conclusion === "timed_out");
        const step = failed ? str(failed.name) : "inspect job setup";
        const hint =
          j.conclusion === "timed_out"
            ? "check runner time and retries"
            : /install|npm ci|dependencies/i.test(step)
              ? "compare lockfile and runtime"
              : /test/i.test(step)
                ? "reproduce the failing test at this revision"
                : "inspect the first failing check";
        items.push(
          `Run ${j.run_id} · ${revision(j.head_sha).slice(0, 12)} · ${str(j.name)} / ${step} · ${hint}`,
        );
      }
      break;
    case "flaky": {
      const outcomes = new Map<string, Map<string, string>>();
      for (const t of rows("tests")) {
        const key = JSON.stringify([str(t.suite), str(t.name), revision(t.sha)]);
        const attempts = outcomes.get(key) ?? new Map<string, string>();
        const attempt = str(t.attempt);
        ok(t.result === "success" || t.result === "failure");
        ok(!attempts.has(attempt) || attempts.get(attempt) === t.result);
        attempts.set(attempt, t.result);
        outcomes.set(key, attempts);
      }
      for (const [key, attempts] of [...outcomes].sort((a, b) => b[1].size - a[1].size)) {
        if (new Set(attempts.values()).size < 2) continue;
        const [suite, name, sha] = JSON.parse(key);
        items.push(
          `${suite} / ${name} · mixed results on ${sha.slice(0, 12)} in ${attempts.size} attempts`,
        );
      }
      break;
    }
    case "review": {
      const paths = rows("changes").map((x) => str(x.path));
      const stem = (p: string) =>
        p
          .split("/")
          .at(-1)
          ?.replace(/(?:\.(?:spec|test)|_test)?\.[^.]+$/, "")
          .replace(/^test_/, "");
      const tests = paths.filter((p) =>
        /(?:^|\/)(?:tests?|__tests__)\/|(?:\.spec|\.test|_test)\.|(?:^|\/)test_/.test(p),
      );
      for (const path of paths)
        if (
          /\.(?:[cm]?[jt]sx?|py|go|rs)$/.test(path) &&
          !tests.includes(path) &&
          !tests.some((t) => stem(t) === stem(path))
        )
          items.push(`${path} · no matching test file changed, check coverage`);
      break;
    }
    case "docs": {
      const removed = new Map<string, string>();
      for (const change of rows("changes"))
        for (const name of list(change.removed)) {
          ok(/^[a-zA-Z_][a-zA-Z0-9_]{2,79}$/.test(name));
          removed.set(name, str(change.path));
        }
      for (const doc of rows("docs")) {
        const path = str(doc.path);
        ok(typeof doc.text === "string" && doc.text.length <= 200000);
        let line = 0;
        for (const text of doc.text.split("\n")) {
          line++;
          for (const name of new Set(text.match(/[a-zA-Z_][a-zA-Z0-9_]*/g) ?? [])) {
            const source = removed.get(name);
            if (source) items.push(`${path}:${line} · check ${name} against ${source}`);
            if (items.length > 100) return { items, totals };
          }
        }
      }
      break;
    }
    case "errors": {
      const commits = new Map<string, Set<string>>();
      for (const commit of rows("commits")) {
        const sha = revision(commit.sha);
        const changed = commits.get(sha) ?? new Set<string>();
        for (const path of list(commit.paths)) changed.add(path);
        commits.set(sha, changed);
      }
      for (const error of rows("errors")) {
        if (error.format !== "incident-v1") {
          ok(positiveId(error.id));
          const release = revision(error.release);
          const paths = list(error.paths);
          items.push(`Incident #${error.id} · ${correlateIncident(commits, release, paths)}`);
          continue;
        }
        const source = incidentLabel(error.source);
        const platform = incidentLabel(error.platform);
        const kind = incidentLabel(error.kind);
        ok(
          [
            "crash",
            "anr",
            "error",
            "log",
            "failed-run",
            "deployment",
            "configuration-change",
          ].includes(kind),
        );
        const id = incidentReference(error.id);
        const build = error.build === undefined ? undefined : incidentReference(error.build);
        const release = error.release === undefined ? undefined : revision(error.release);
        const paths = error.paths === undefined ? [] : list(error.paths);
        const evidence = release
          ? paths.length
            ? correlateIncident(commits, release, paths)
            : "no repository path evidence"
          : "map the affected build to a commit";
        items.push(
          `${source} / ${platform} / ${kind} #${id}${build ? ` (build ${build})` : ""} · ${evidence}`,
        );
      }
      break;
    }
    case "support": {
      const groups = new Map<string, Data[]>();
      for (const ticket of rows("tickets")) {
        ok(positiveId(ticket.id));
        const component = str(ticket.component);
        ok(/^[\w.-]+$/.test(component));
        group(groups, JSON.stringify([component, str(ticket.fingerprint)]), { number: ticket.id });
      }
      for (const [key, ids] of groups)
        items.push(`Draft issue · ${JSON.parse(key)[0]} · reports ${numbers(ids)}`);
      break;
    }
  }
  return { items, totals };
}
export function report(c: Config, source: unknown, now = Date.now()) {
  const data = object(source);
  ok(data.repoId === c.repoId);
  const partial = data.partial ?? [];
  ok(Array.isArray(partial) && partial.every((v) => typeof v === "string"));
  const sections = c.recipes.map((id) => {
    const missing = catalog[id].uses.filter(
      (key) => !Array.isArray(data[key]) || partial.includes(key),
    );
    try {
      const { items, totals } =
        id === "branches" && missing.length
          ? { items: [], totals: undefined }
          : analyze(id, c, data, now);
      return {
        id,
        items: items.slice(0, 100),
        totals,
        incomplete: missing.length > 0 || items.length > 100,
        missing,
      };
    } catch {
      return {
        id,
        items: [],
        incomplete: true,
        missing: missing.length ? missing : ["invalid evidence"],
      };
    }
  });
  return { repo: c.repo, repoId: c.repoId, sections };
}
export type Report = ReturnType<typeof report>;

export function sample(repoId: number, now = Date.now()) {
  const sha = "a".repeat(40);
  const pr = {
    number: 12,
    title: "fix: restore zero totals",
    state: "closed",
    merged_at: new Date(now - 3600000).toISOString(),
    updated_at: new Date(now - 20 * day).toISOString(),
    labels: [],
    base: { ref: "main" },
    head: { ref: "totals", repo: { id: repoId }, sha },
  };
  const test = { name: "totals", suite: "node24", sha };
  return {
    repoId,
    defaultBranch: "main",
    pulls: [
      pr,
      {
        ...pr,
        number: 18,
        state: "open",
        merged_at: null,
        title: "WIP: update packages",
        head: { ...pr.head, ref: "packages" },
        user: { type: "Bot", id: 29139614, login: "renovate[bot]" },
      },
    ],
    issues: [],
    branches: [{ name: "totals", protected: false, commit: { sha } }],
    jobs: [
      {
        run_id: 42,
        head_sha: sha,
        name: "Checks",
        conclusion: "failure",
        steps: [{ name: "Run tests", conclusion: "failure" }],
      },
    ],
    tests: [
      { ...test, result: "failure", attempt: "1" },
      { ...test, result: "success", attempt: "2" },
    ],
    changes: [{ path: "src/cart.ts", removed: ["cartTotal"] }],
    docs: [{ path: "docs/api.md", text: "Call cartTotal here." }],
    errors: [{ id: 17, release: sha, paths: ["src/cart.ts"] }],
    commits: [{ sha, paths: ["src/cart.ts"] }],
    tickets: [
      { id: 23, component: "cart", fingerprint: "totals" },
      { id: 24, component: "cart", fingerprint: "totals" },
    ],
  };
}
