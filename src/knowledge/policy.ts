import { skills } from "../compliance/catalog.ts";
import { instructionOverride, protectedPath, riskyText, unsafeChar } from "../core.ts";
import { object, requireValue as ok, positiveId } from "../github/rest.ts";
import { engines, searchOptions } from "./search.ts";

export const labels = {
  datadog: "Datadog",
  confluence: "Confluence",
  diagnostics: "Diagnostics",
  context7: "Context7",
  web: "Web search",
  deepwiki: "DeepWiki",
  skill: "Skill",
  linear: "Linear",
  notion: "Notion",
  sentry: "Sentry",
  cloudflare: "Cloudflare",
  figma: "Figma",
  mcp: "Custom MCP",
};
export type Kind = keyof typeof labels;
export type Scope = { ownerId: number; repoId: number; private: boolean };
type Task = "review" | "work" | "question";
type Target = { path: string; patch?: string };
type Source = ReturnType<typeof source>;
export type Plan = { scope: Scope; maxLookups: number; entries: Source[] };

function fields(value: unknown, allowed: string[]) {
  const row = object(value);
  ok(Object.keys(row).every((k) => allowed.includes(k)));
  return row;
}
function identifier(id: unknown): asserts id is string {
  ok(typeof id === "string" && /^[a-z][a-z0-9-]{0,47}$/.test(id));
}
function safe(value: unknown, limit: number): asserts value is string {
  ok(
    typeof value === "string" &&
      value.trim() &&
      value.length <= limit &&
      !riskyText.test(value) &&
      !instructionOverride(value) &&
      !unsafeChar.test(value.replace(/[\r\n\t]/g, "")),
  );
}
export const builtins = {
  ...skills,
  accessibility:
    "Check keyboard navigation, accessible names, focus restoration and error announcements.",
  performance: "Trace unbounded work, repeated queries and avoidable allocations on hot paths.",
  "minimal-change":
    "Use the smallest change that resolves the failing case. Preserve existing APIs and avoid unrelated edits.",
  react: "Check effect cleanup, stale closures, render purity and stable keys across reordering.",
  "web-compatibility":
    "Check browser support, progressive enhancement, responsive layouts and reduced motion.",
};
export function skillText(name: unknown, description: unknown, body: unknown) {
  ok(typeof name === "string" && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name) && name.length <= 64);
  safe(description, 1024);
  safe(body, 2000);
  return { kind: "skill" as const, name, description, body };
}
function source(id: string, value: unknown) {
  identifier(id);
  const { kind, paths = [], tasks = ["review"] } = object(value);
  ok(typeof kind === "string" && Object.hasOwn(labels, kind));
  ok(
    Array.isArray(tasks) &&
      tasks.length &&
      tasks.length <= 3 &&
      tasks.every((t) => t === "review" || t === "work" || t === "question"),
  );
  ok(
    Array.isArray(paths) &&
      paths.length <= 12 &&
      paths.every(
        (p) =>
          typeof p === "string" &&
          /^[\w-][\w./-]*$/.test(p) &&
          !protectedPath(p.replace(/\/$/, "")),
      ),
  );
  const common = { id, paths: paths as string[], tasks: tasks as Task[] };
  const base = ["kind", "paths", "tasks"];
  if (kind === "skill") {
    const builtin = object(value).builtin;
    if (builtin !== undefined) {
      fields(value, [...base, "builtin"]);
      ok(typeof builtin === "string" && Object.hasOwn(builtins, builtin));
      return {
        ...common,
        ...skillText(builtin, builtin, builtins[builtin as keyof typeof builtins]),
      };
    }
    const { name, description, body } = fields(value, [...base, "name", "description", "body"]);
    return { ...common, ...skillText(name, description, body) };
  }
  if (kind === "context7" || kind === "web" || kind === "deepwiki") {
    const {
      package: pkg,
      version,
      topic = "API compatibility and breaking changes",
      library,
      repo,
    } = fields(value, [
      ...base,
      "package",
      "version",
      "topic",
      ...(kind === "web"
        ? ["providers", "mode", "cacheSeconds", "domains"]
        : [kind === "context7" ? "library" : "repo"]),
    ]);
    ok(typeof pkg === "string" && pkg.length <= 120 && /^(?:@[\w.-]+\/)?[\w-][\w.-]*$/.test(pkg));
    ok(
      version === undefined ||
        (typeof version === "string" && /^\d{1,4}(?:\.\d{1,5}){0,2}$/.test(version)),
    );
    safe(topic, 150);
    ok(/^[\w .,+()-]+$/.test(topic));
    if (kind === "context7")
      ok(typeof library === "string" && /^\/[\w.-]+\/[\w.-]{1,150}$/.test(library));
    if (kind === "deepwiki") ok(typeof repo === "string" && /^[\w.-]+\/[\w.-]{1,150}$/.test(repo));
    return {
      ...common,
      kind: kind as "context7" | "web" | "deepwiki",
      pkg,
      search: kind === "web" ? searchOptions(object(value)) : undefined,
      topic,
      version,
      library: library as string | undefined,
      repo: repo as string | undefined,
    };
  }
  fields(value, base);
  return { ...common, kind: kind as Exclude<Kind, "skill" | "context7" | "web" | "deepwiki"> };
}
function matches(s: Source, files: Target[]) {
  return files.some(({ path, patch }) => {
    if (s.paths.length && !s.paths.some((p) => (p.endsWith("/") ? path.startsWith(p) : path === p)))
      return false;
    if (!("pkg" in s)) return true;
    if (!patch) return !!s.paths.length;
    const blocks = patch.match(/^\+.*(?:\n\+.*)*/gm) ?? [];
    return blocks
      .flatMap((block) =>
        block.startsWith("+") && !/(^|\/)package\.json$/.test(path)
          ? [block.replaceAll("\n+", "\n")]
          : block.split("\n"),
      )
      .some((line) => {
        if (!line.startsWith("+")) return false;
        if (/(^|\/)package\.json$/.test(path)) {
          const dep = /^\+\s*"([^"]+)"\s*:\s*"[~^]?(\d+(?:\.\d+){0,2})"/.exec(line);
          return (
            dep?.[1] === s.pkg &&
            (!s.version || dep[2] === s.version || dep[2]?.startsWith(s.version + ".") === true)
          );
        }
        for (const m of line.matchAll(
          /\b(?:from\s*|import\s*(?:\(\s*)?|require\s*\(\s*)["']([^"']+)["']/g,
        ))
          if (m[1] === s.pkg || m[1]?.startsWith(s.pkg + "/")) return true;
        return false;
      });
  });
}
export function lookupKeys(plan: Plan) {
  const keys = new Set<string>();
  if (plan.maxLookups)
    for (const entry of plan.entries) {
      if (entry.kind === "context7") keys.add("CONTEXT7_API_KEY");
      else if ("search" in entry && entry.search) {
        for (const provider of entry.search.providers) keys.add(engines[provider].key);
      } else if (!("pkg" in entry) && entry.kind !== "skill" && entry.kind !== "diagnostics") {
        keys.add("HEXYBOT_MCP_CONNECTIONS");
        keys.add("HEXYBOT_REPOSITORY_MCP_CONNECTIONS");
      }
    }
  return [...keys];
}

export function selectKnowledge(plan: Plan, files: Target[]): Plan {
  return { ...plan, entries: plan.entries.filter((s) => matches(s, files)) };
}

// Both layers belong to the operator. Untrusted files can select a preapproved
// topic, never define an endpoint, credential, tool, version or query.
export function planKnowledge(
  value: unknown,
  scope: Scope,
  task: Task,
  files?: Target[],
  override?: unknown,
): Plan {
  const {
    ownerId,
    sources,
    defaults = {},
    repositories,
    deny = [],
    maxLookups = 3,
  } = fields(value, ["ownerId", "sources", "defaults", "repositories", "deny", "maxLookups"]);
  ok(
    positiveId(ownerId) &&
      Number.isInteger(maxLookups) &&
      typeof maxLookups === "number" &&
      maxLookups >= 0 &&
      maxLookups <= 6,
  );
  ok(Array.isArray(deny) && deny.every((k) => typeof k === "string" && Object.hasOwn(labels, k)));
  const catalog = new Map(Object.entries(object(sources)).map(([id, v]) => [id, source(id, v)]));
  ok(catalog.size <= 64);
  const empty = { scope, maxLookups, entries: [] };
  const repos = object(repositories);
  if (ownerId !== scope.ownerId || !positiveId(scope.repoId) || !Object.hasOwn(repos, scope.repoId))
    return empty;
  const repo = fields(repos[String(scope.repoId)], [
    "root",
    "private",
    "public",
    "disabled",
    "use",
    "allow",
  ]);
  for (const flag of [repo.private, repo.public, repo.disabled])
    ok(flag === undefined || typeof flag === "boolean");
  if (repo.disabled || (!scope.private && repo.public !== true)) return empty;
  const choices = new Map<string, string>();
  const allowed = repo.allow === undefined ? [] : repo.allow;
  ok(Array.isArray(allowed) && allowed.every((id) => typeof id === "string" && catalog.has(id)));
  const layers = [object(defaults), object(repo.use === undefined ? {} : repo.use)];
  if (override !== undefined) {
    const setting = fields(override, ["ownerId", "repoId", "use", "disabled"]);
    ok(
      setting.ownerId === scope.ownerId &&
        setting.repoId === scope.repoId &&
        (setting.disabled === undefined || typeof setting.disabled === "boolean"),
    );
    if (setting.disabled) return empty;
    const selection = object(setting.use);
    ok(Object.values(selection).every((id) => id === null || allowed.includes(id)));
    layers.push(selection);
  }
  for (const layer of layers) {
    for (const [slot, id] of Object.entries(layer)) {
      identifier(slot);
      if (id === null) choices.delete(slot);
      else {
        identifier(id);
        ok(catalog.has(id));
        choices.set(slot, id);
      }
    }
  }
  const entries: Source[] = [];
  for (const id of new Set(choices.values())) {
    const s = catalog.get(id);
    ok(s);
    if (!s.tasks.includes(task) || deny.includes(s.kind)) continue;
    if (s.kind === "diagnostics" && task !== "review") continue;
    if (!scope.private && !("pkg" in s) && s.kind !== "skill" && s.kind !== "diagnostics") continue;
    entries.push(s);
  }
  ok(entries.length <= 12);
  const plan = { scope, maxLookups, entries };
  return files ? selectKnowledge(plan, files) : plan;
}

export function repositorySettings(env: NodeJS.ProcessEnv): unknown {
  return env.HEXYBOT_REPOSITORY_KNOWLEDGE
    ? JSON.parse(env.HEXYBOT_REPOSITORY_KNOWLEDGE)
    : undefined;
}

export function localKnowledge(env: NodeJS.ProcessEnv, root: string) {
  if (!env.HEXYBOT_KNOWLEDGE) return;
  const config = object(JSON.parse(env.HEXYBOT_KNOWLEDGE));
  const targets = Object.entries(object(config.repositories)).filter(
    ([, v]) => object(v).root === root,
  );
  if (!targets.length) return;
  const [pair] = targets;
  ok(
    pair &&
      targets.length === 1 &&
      positiveId(config.ownerId) &&
      String(Number(pair[0])) === pair[0],
  );
  return planKnowledge(
    config,
    { ownerId: config.ownerId, repoId: Number(pair[0]), private: object(pair[1]).private === true },
    "review",
    undefined,
    repositorySettings(env),
  );
}
