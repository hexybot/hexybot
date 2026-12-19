import { digest, protectedPath, type Snapshot } from "../core.ts";
import { object, requireValue as ok } from "../github/rest.ts";
import { catalog, type Framework } from "./catalog.ts";
import { rules } from "./rules.ts";

export { catalog, guidance } from "./catalog.ts";
export const revision = "1.0";
function fields(value: unknown, keys: string[]) {
  const row = object(value);
  ok(Object.keys(row).every((k) => keys.includes(k)));
  return row;
}
function list<T>(value: unknown, parse: (item: unknown) => T, max = 100) {
  ok(Array.isArray(value) && value.length <= max);
  return value.map(parse);
}
function label(value: unknown) {
  ok(typeof value === "string" && /^[a-zA-Z][a-zA-Z0-9_.-]{0,47}$/.test(value));
  return value;
}
function flag(value: unknown, fallback = true) {
  if (value === undefined) return fallback;
  ok(typeof value === "boolean");
  return value;
}
export function frameworks(ids: unknown): Framework[] {
  const result = list(
    ids,
    (id) => {
      ok(typeof id === "string" && Object.hasOwn(catalog, id));
      return id as Framework;
    },
    Object.keys(catalog).length,
  );
  ok(result.length && new Set(result).size === result.length);
  return result;
}
function paths(value: unknown) {
  return list(
    value,
    (item) => {
      ok(
        typeof item === "string" &&
          /^[\w.-][\w./-]*$/.test(item) &&
          !protectedPath(item.replace(/\/$/, "")),
      );
      return item;
    },
    40,
  );
}
export function configure(value: unknown) {
  const root = object(value);
  if (root.compliance === undefined) return;
  ok(root.version === undefined || root.version === 1);
  const c = fields(root.compliance, [
    "enabled",
    "frameworks",
    "review",
    "include",
    "exclude",
    "owner",
    "exceptions",
    "custom",
    "release",
  ]);
  if (!flag(c.enabled, false)) return;
  const selected = frameworks(c.frameworks);
  const options = fields(c.review === undefined ? {} : c.review, [
    "pullRequests",
    "featureRequests",
    "codeGeneration",
    "scheduledAudit",
    "mode",
  ]);
  const { scheduledAudit = "off", mode = "advisory" } = options;
  ok(scheduledAudit === "off" || scheduledAudit === "weekly" || scheduledAudit === "daily");
  ok(mode === "advisory" || mode === "gate");
  const exceptions = list(c.exceptions === undefined ? [] : c.exceptions, (v) => {
    const { fingerprint, owner, ticket, expires } = fields(v, [
      "fingerprint",
      "owner",
      "ticket",
      "expires",
    ]);
    ok(typeof fingerprint === "string" && /^[a-f0-9]{64}$/.test(fingerprint));
    ok(
      typeof expires === "string" &&
        /^\d{4}-\d\d-\d\d$/.test(expires) &&
        new Date(expires).toISOString().slice(0, 10) === expires,
    );
    return { fingerprint, owner: label(owner), ticket: label(ticket), expires };
  });
  ok(new Set(exceptions.map((e) => e.fingerprint)).size === exceptions.length);
  const custom = list(
    c.custom === undefined ? [] : c.custom,
    (v) => {
      const { id, rule } = fields(v, ["id", "rule"]);
      ok(typeof rule === "string" && rules.some((r) => r.id === rule));
      return { id: label(id), rule };
    },
    30,
  );
  const policy = {
    frameworks: selected,
    custom,
    exceptions,
    owner: c.owner === undefined ? undefined : label(c.owner),
    include: paths(c.include === undefined ? [] : c.include),
    exclude: paths(c.exclude === undefined ? [] : c.exclude),
    review: {
      mode,
      scheduledAudit,
      pullRequests: flag(options.pullRequests),
      featureRequests: flag(options.featureRequests),
      codeGeneration: flag(options.codeGeneration),
    },
  };
  const release = c.release === undefined ? undefined : releasePolicy(c.release, policy);
  return { ...policy, release };
}

type Scope = { include: string[]; exclude: string[]; frameworks: Framework[] };
function releasePolicy(value: unknown, policy: Scope) {
  const { artifact, sbom, requirements = [] } = fields(value, ["artifact", "sbom", "requirements"]);
  ok(sbom === undefined || sbom === "SPDX" || sbom === "CycloneDX");
  ok(typeof artifact === "string" && /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,159}$/.test(artifact));
  function file(value: unknown, type: "code" | "docs") {
    ok(
      typeof value === "string" &&
        /^[\w./-]+$/.test(value) &&
        kind(policy, value) === type &&
        !/\.json$/i.test(value),
    );
    return value;
  }
  const rows = list(requirements, (item) => {
    const { id, framework, control, document, design, implementation, test } = fields(item, [
      "id",
      "framework",
      "control",
      "document",
      "design",
      "implementation",
      "test",
    ]);
    ok(typeof id === "string" && /^[a-zA-Z][\w.-]{0,47}\/[a-zA-Z][\w.-]{0,47}$/.test(id));
    const [selected] = frameworks([framework]);
    ok(selected && policy.frameworks.includes(selected));
    ok(
      typeof control === "string" &&
        /^[a-zA-Z0-9][a-zA-Z0-9_. ()/-]{0,63}$/.test(control) &&
        control.trim() === control,
    );
    ok(implementation !== test && document !== design);
    return {
      id,
      framework: selected,
      control,
      document: file(document, "docs"),
      design: design === undefined ? undefined : file(design, "docs"),
      implementation: file(implementation, "code"),
      test: file(test, "code"),
    };
  });
  ok(new Set(rows.map((r) => r.id)).size === rows.length);
  return { artifact, sbom, requirements: rows };
}
export type Policy = NonNullable<ReturnType<typeof configure>>;
export function parseConfig(bytes: Buffer) {
  ok(bytes.length <= 32768);
  return configure(strictJson(bytes));
}
export function strictJson(bytes: Buffer): unknown {
  const text = new TextDecoder("utf8", { fatal: true }).decode(bytes);
  // Validate JSON first, then count member names before and after parsing.
  // This catches repeated keys including escaped aliases without evaluating YAML.
  const parsed = JSON.parse(text);
  let names = 0,
    quoted = false;
  for (let i = 0; i < text.length; i++) {
    if (quoted && text[i] === "\\") i++;
    else if (text[i] === '"') quoted = !quoted;
    else if (!quoted && text[i] === ":") names++;
  }
  function count(v: unknown, depth = 0): number {
    ok(depth <= 64);
    if (typeof v === "number") ok(Number.isFinite(v));
    if (!v || typeof v !== "object") return 0;
    let n = Array.isArray(v) ? 0 : Object.keys(v).length;
    for (const item of Object.values(v)) n += count(item, depth + 1);
    return n;
  }
  ok(count(parsed) === names);
  return parsed;
}
function matches(paths: string[], path: string) {
  return paths.some((p) => (p.endsWith("/") ? path.startsWith(p) : path === p));
}
export function kind(policy: Scope, path: string) {
  if (protectedPath(path)) return;
  if ((policy.include.length && !matches(policy.include, path)) || matches(policy.exclude, path))
    return;
  if (
    /(?:^|\/)(?:vendor|dist|node_modules|coverage|generated)\/|\.min\.[cm]?js$|(?:^|\/)(?:package-lock\.json|pnpm-lock.yaml|yarn.lock|bun.lock)$/i.test(
      path,
    )
  )
    return;
  if (
    /\.(?:mdx?|markdown|rst|adoc|asciidoc)$/i.test(path) ||
    /(?:^|\/)README(?:\.txt)?$|^docs\/.*\.txt$/i.test(path)
  )
    return "docs";
  if (
    /\.(?:[cm]?[jt]sx?|py|rb|go|rs|java|kt|swift|scala|php|cs|[ch](?:pp)?|sh|bash|ps1|sql|tf|tfvars|json|ya?ml|toml|ini|conf|xml|vue|svelte|dart|ex|exs|lua|gradle|properties|proto|graphql|html?)$|(?:^|\/)(?:Dockerfile|Makefile)$/i.test(
      path,
    )
  )
    return "code";
}
export function controls(policy: Policy, rule: (typeof rules)[number]) {
  return [
    ...policy.frameworks.flatMap((id) => (rule.mapping[id] ? [id + " " + rule.mapping[id]] : [])),
    ...policy.custom.filter((item) => item.rule === rule.id).map((item) => item.id),
  ];
}
type Hit = {
  fingerprint: string;
  path: string;
  line: number;
  rule: string;
  severity: string;
  controls: string[];
  status: "expired" | "excepted" | "open";
  owner?: string;
  evidence: string;
  fix: string;
  verify: string;
  exception?: Policy["exceptions"][number];
};
export const today = () => new Date().toISOString().slice(0, 10);
export function inspector(policy: Policy, date = today()) {
  const checks = rules
    .map((rule) => ({ rule, controls: controls(policy, rule) }))
    .filter((c) => c.controls.length);
  const findings: Hit[] = [];
  const reasons: Record<string, number> = {};
  let code = 0,
    docs = 0;
  function skip(reason: string) {
    reasons[reason] = (reasons[reason] ?? 0) + 1;
  }
  return {
    skip,
    file(path: string, rows: Iterable<[number, string]>) {
      const type = kind(policy, path);
      if (!type) return;
      if (protectedPath(path)) return skip("protected");
      if (type === "code") code++;
      else docs++;
      for (const [line, text] of rows) {
        if (text.length > 4096) {
          skip("long line");
          continue;
        }
        if (type === "code" && /^\s*(?:\/\/|#|\/\*|\*)/.test(text)) continue;
        for (const { rule, controls } of checks) {
          if (rule.scope !== "both" && rule.scope !== type) continue;
          if (rule.id === "insecure-dependency" && !/(^|\/)package.json$/.test(path)) continue;
          if (!rule.pattern.test(text)) continue;
          if (findings.length >= 500) {
            skip("finding limit");
            return;
          }
          const fingerprint = digest([revision, path, rule.id, text.trim()]);
          const exception = policy.exceptions.find((e) => e.fingerprint === fingerprint);
          findings.push({
            fingerprint,
            path,
            line,
            rule: rule.id,
            controls,
            severity: rule.severity,
            owner: exception?.owner ?? policy.owner,
            exception,
            status: !exception ? "open" : date >= exception.expires ? "expired" : "excepted",
            evidence: rule.evidence,
            fix: rule.fix,
            verify: rule.verify,
          });
        }
      }
    },
    report() {
      const partial = Object.keys(reasons).length > 0 || code + docs === 0;
      return {
        enabled: true,
        revision,
        date,
        policyDigest: digest(policy),
        scope: digest([revision, policy.frameworks, policy.include, policy.exclude, policy.custom]),
        frameworks: policy.frameworks.map((id) => ({ id, version: catalog[id].version })),
        coverage: { code, docs, partial, reasons },
        findings,
        checks: checks.map(({ rule, controls }) => ({
          rule: rule.id,
          controls,
          hits: findings.filter((f) => f.rule === rule.id).length,
        })),
        summary: {
          open: findings.filter((f) => f.status !== "excepted").length,
          excepted: findings.filter((f) => f.status === "excepted").length,
          expired: policy.exceptions.filter((e) => date >= e.expires).length,
        },
        limits: "Pattern matches require review. No certification or operational assessment.",
      };
    },
  };
}
export type Report = ReturnType<ReturnType<typeof inspector>["report"]>;
export function inspectPatch(policy: Policy, input: Snapshot, date = today()) {
  const scan = inspector(policy, date);
  for (const { path, patch, lines } of input.files) {
    const additions = patch.split("\n").filter((row) => row.startsWith("+"));
    scan.file(
      path,
      lines.map((line, i) => [line, additions[i]?.slice(1) ?? ""]),
    );
  }
  for (const item of input.skipped)
    if (kind(policy, item.path) || item.path === "[hidden]") scan.skip("unreviewed patch");
  return scan.report();
}
export function feedback(report: Report) {
  const { coverage, findings } = report;
  const out = [
    `**Compliance review** · ${report.frameworks.map((f) => f.id).join(", ")} · ${coverage.code} code and ${coverage.docs} documentation files · added lines only`,
  ];
  if (coverage.partial)
    out.push("Partial coverage. Check omissions before relying on these results.");
  const ranked = [...findings].sort(
    (a, b) =>
      Number(a.status === "excepted") - Number(b.status === "excepted") ||
      Number(b.severity === "high") - Number(a.severity === "high"),
  );
  for (const f of ranked.slice(0, 10)) {
    const path = /^[\w./-]{1,160}$/.test(f.path) ? f.path : "[file]";
    out.push(
      `**${f.severity} · ${f.controls.join(", ")} · ${f.status}** at \`${path}:${f.line}\`\n\n${f.evidence} ${f.fix} ${f.verify}`,
    );
  }
  if (ranked.length > 10) {
    const additional = ranked.slice(10);
    out.push(
      `${additional.length} additional matches (${additional.filter((f) => f.severity === "high").length} high severity). Run the private scan for locations and fixes.`,
    );
  }
  if (!findings.length && report.checks.length) out.push("No matches in the checked lines.");
  if (report.frameworks.some(({ id }) => id === "SLSA" || id === "SPDX" || id === "CycloneDX"))
    out.push(
      "This patch review provides release guidance only for SLSA and SBOM profiles. Verify the built artifact separately with a configured `compliance release-gate`.",
    );

  out.push(
    "For a full scan of eligible code and documentation, run `hexybot compliance audit` from a trusted checkout.",
  );
  out.push(report.limits);
  return out.join("\n\n");
}

export function reviewScope(policy: Policy, input: Snapshot) {
  const indices = input.files.flatMap((file, i) => (kind(policy, file.path) ? [i] : []));
  return indices.length ? { ids: policy.frameworks, indices } : undefined;
}
export function validateScope(raw: unknown, input: Snapshot) {
  const { ids, indices } = fields(raw, ["ids", "indices"]);
  ok(
    Array.isArray(indices) &&
      indices.length > 0 &&
      indices.length <= input.files.length &&
      indices.every((i) => Number.isSafeInteger(i) && i >= 0 && i < input.files.length),
  );
  return { ids: frameworks(ids), indices: indices as number[] };
}
