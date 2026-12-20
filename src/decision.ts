import { object, requireValue as ok } from "./github/rest.ts";
import type { Plan } from "./teams.ts";

const modes = ["auto", "economy", "maximum", "council", "team", "balanced", "quality"] as const;
export type Mode = (typeof modes)[number];
export function isMode(mode: unknown): mode is Mode {
  return modes.some((m) => m === mode);
}
export function planned(mode: string) {
  return mode === "balanced" || mode === "quality";
}
export function eligible(mode: Mode, ceiling: number, jev: boolean, plan: Plan) {
  const overhead = planned(mode) ? 1 + Number(jev) : 0;
  if (plan.calls + overhead > Math.min(ceiling, mode === "balanced" ? 4 : 5)) return false;
  if (mode === "council" || mode === "team") return plan.mode === mode;
  return mode !== "economy" || plan.mode === "solo";
}
export function diversity(p: Plan) {
  return new Set(p.members.map((m) => m.model)).size;
}
export function profileTask(input: unknown) {
  const data = object(input);
  const paths = Array.isArray(data.files) ? data.files.map((f) => String(object(f).path)) : [];
  const bytes = Buffer.byteLength(JSON.stringify(data));
  const sensitive = paths.some((path) =>
    /(?:auth|crypto|payment|migration|permission|session|token|security|billing|credential|lockfile)/i.test(
      path,
    ),
  );
  const complex = paths.length >= 6 || bytes >= 16000;
  const risk = sensitive
    ? "sensitive"
    : complex
      ? "complex"
      : data.task === "draft" ||
          data.task === "agent" ||
          data.task === "ci" ||
          paths.length > 2 ||
          bytes > 4000
        ? "moderate"
        : "routine";
  return { risk, bytes, files: paths.length };
}
export function simulate(plans: Plan[], mode: string, input: unknown) {
  ok(plans.length);
  const signals = profileTask(input);
  const order =
    mode === "maximum" || signals.risk === "complex"
      ? ["team", "council", "solo"]
      : signals.risk === "routine"
        ? ["solo", "council", "team"]
        : ["council", "team", "solo"];
  const ranking = allowed(plans, input)
    .map((p) => ({
      scenario: p.name,
      kind: p.mode,
      models: diversity(p),
      calls: p.calls,
      cost: p.members.some((m) => m.card?.cost === undefined)
        ? null
        : p.members.reduce((n, m) => n + (m.card?.cost ?? 1e9), 0) +
          (p.mode === "team" ? (p.members[0]?.card?.cost ?? 1e9) : 0),
      penalty: p.members.reduce((n, m) => n + scoreCard(m.card), 0) / p.members.length,
    }))
    .sort(
      (a, b) =>
        order.indexOf(a.kind) - order.indexOf(b.kind) ||
        (mode === "economy"
          ? (a.cost ?? Number.MAX_SAFE_INTEGER) - (b.cost ?? Number.MAX_SAFE_INTEGER)
          : 0) ||
        b.models - a.models ||
        a.penalty - b.penalty ||
        a.calls - b.calls,
    );
  return { signals, ranking, recommended: ranking[0]?.scenario };
}

const areas = [
  "security",
  "dependencies",
  "infrastructure",
  "tests",
  "documentation",
  "source",
] as const;
type Area = (typeof areas)[number];
function reviewArea(path: string): Area {
  if (/(?:auth|crypto|permission|session|token|security|credential)/i.test(path)) return "security";
  if (
    /(?:^|\/)(?:package(?:-lock)?\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lock|requirements.*\.txt|go\.mod|Cargo\.(?:toml|lock))$/i.test(
      path,
    )
  )
    return "dependencies";
  if (/(?:^|\/)(?:tests?|__tests__)\/|\.(?:test|spec)\./i.test(path)) return "tests";
  if (/\.(?:mdx?|rst)$/i.test(path)) return "documentation";
  if (/(?:^|\/)Dockerfile|\.(?:ya?ml|tf|toml|json)$/i.test(path)) return "infrastructure";
  return "source";
}
export type Card = {
  reviewAreas?: Area[];
  role?: keyof typeof briefs;
  tasks?: string[];
  maxBytes?: number;
  cost?: number;
  latencyMs?: number;
  quality?: number;
};
export function cards(
  raw: unknown,
  pool: ReadonlyMap<string, unknown>,
  adaptive = true,
): Record<string, Card> {
  const entries = Object.entries(object(raw === undefined ? {} : raw));
  for (const [key, value] of entries) {
    ok(pool.has(key));
    for (const [k, v] of Object.entries(object(value))) {
      if (k === "role") ok(typeof v === "string" && Object.hasOwn(briefs, v));
      else if (k === "reviewAreas")
        ok(
          adaptive &&
            Array.isArray(v) &&
            v.length > 0 &&
            v.length <= areas.length &&
            new Set(v).size === v.length &&
            v.every((a) => areas.includes(a)),
        );
      else if (k === "tasks")
        ok(
          Array.isArray(v) &&
            v.length > 0 &&
            v.length <= 50 &&
            v.every((t) => typeof t === "string" && /^[a-z][a-z0-9-]{0,39}$/.test(t)),
        );
      else
        ok(
          ["maxBytes", "cost", "latencyMs", "quality"].includes(k) &&
            typeof v === "number" &&
            Number.isSafeInteger(v) &&
            v >= 0 &&
            v <= (k === "quality" ? 100 : 1e9),
        );
    }
  }
  return Object.fromEntries(entries) as Record<string, Card>;
}
export function supports(card: Card | undefined, task: string, bytes: number) {
  return (!card?.tasks || card.tasks.includes(task)) && bytes <= (card?.maxBytes ?? Infinity);
}
export function compatible(card: Card | undefined, input: unknown) {
  const { task, files } = object(input);
  return (
    supports(card, String(task), Buffer.byteLength(JSON.stringify(input))) &&
    (task !== "review" ||
      !card?.reviewAreas ||
      (Array.isArray(files) &&
        files.every((f) => card.reviewAreas?.includes(reviewArea(String(object(f).path))))))
  );
}
export function allowed(plans: Plan[], input: unknown) {
  return plans.filter((p) => p.members.every((m) => compatible(m.card, input)));
}
export function recoveryName(raw: unknown, plans: Plan[], mode: string) {
  if (raw === undefined) return;
  ok(
    planned(mode) &&
      typeof raw === "string" &&
      plans.some((p) => p.name === raw && p.mode === "solo"),
  );
  return raw;
}
export function scoreCard(c?: Card) {
  return (
    (100 - (c?.quality ?? 80)) / 100 +
    (0.1 * (c?.cost ?? 0)) / ((c?.cost ?? 0) + 10000) +
    (0.1 * (c?.latencyMs ?? 0)) / ((c?.latencyMs ?? 0) + 1000)
  );
}

const briefs = {
  explorer: "Locate relevant dependencies and summarize the evidence.",
  architect: "Identify design constraints and a minimal decomposition.",
  implementer: "Focus on the smallest change meeting the acceptance criteria.",
  debugger: "Identify the failure mechanism and a reproducible trigger.",
  tests: "Focus on missing regression coverage and boundary conditions.",
  compatibility: "Check backward compatibility and migration behavior.",
  security: "Check access boundaries and accidental data exposure.",
  documentation: "Check user-visible behavior and documentation accuracy.",
  critic: "Seek counterexamples to proposed conclusions. Ground objections in the evidence.",
  verifier: "Compare the result to each requirement. Never claim a check ran without evidence.",
};
export function specialize(
  card: Card | undefined,
  run: import("./review.ts").Engine,
): import("./review.ts").Engine {
  const role = card?.role;
  return role ? (system, ...args) => run(system + " " + briefs[role], ...args) : run;
}
