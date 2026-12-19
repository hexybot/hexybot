import { parse } from "yaml";
import { secretPath } from "../drafts/tree.ts";
import { object, requireValue as ok, positiveId } from "../github/rest.ts";

const documents =
  /(?:^|\/)(?:agents\.md|claude\.md|gemini\.md|qwen\.md|readme(?:\.[a-z-]+)?\.md|contributing\.md|architecture\.md|runbook\.md|copilot-instructions\.md|codeowners)$|(?:^|\/)docs\/.*\.md$|^\.github\/instructions\/.+\.instructions\.md$/i;
const automation =
  /(?:^|\/)(?:\.github\/workflows\/[^/]+\.ya?ml|\.buildkite\/pipeline\.ya?ml|\.gitlab-ci\.ya?ml|\.circleci\/config\.ya?ml|azure-pipelines\.ya?ml|bitbucket-pipelines\.ya?ml|jenkinsfile)$/i;
const stackSignals = {
  infrastructure:
    /(?:\.tf(?:\.json)?|\.bicep)$|(?:^|\/)(?:terragrunt\.hcl|cdk\.json|pulumi\.ya?ml|kustomization\.ya?ml|chart\.ya?ml|ansible\.cfg)$/i,
  containers:
    /(?:^|\/)(?:dockerfile(?:\.[^/]+)?|containerfile(?:\.[^/]+)?|(?:docker-)?compose\.ya?ml)$/i,
  web: /(?:^|\/)(?:index\.html|(?:vite|next|nuxt|astro|svelte|playwright|cypress)\.config\.[cm]?[jt]s)$/i,
  application:
    /(?:^|\/)(?:package\.json|pyproject\.toml|requirements\.txt|go\.mod|cargo\.toml|pom\.xml|build\.gradle(?:\.kts)?|gemfile|composer\.json|mix\.exs|package\.swift|[^/]+\.(?:[cf]sproj|sln))$/i,
};

function evidence(paths: string[], pattern: RegExp) {
  const matches = paths.filter((path) => pattern.test(path));
  return { paths: matches.slice(0, 24), count: matches.length };
}

export function repositorySignals(regularPaths: string[]) {
  const paths = regularPaths.filter((path) => !/[\p{Cc}\p{Cf}]/u.test(path) && !secretPath(path));
  const stacks = Object.fromEntries(
    Object.entries(stackSignals)
      .map(([kind, pattern]) => [kind, evidence(paths, pattern)] as const)
      .filter(([, summary]) => summary.count > 0),
  );
  return { documents: evidence(paths, documents), automation: evidence(paths, automation), stacks };
}

function mapping(x: unknown): x is Record<string, unknown> {
  return !!x && typeof x === "object" && !Array.isArray(x);
}
export function inspectWorkflow(text: string) {
  try {
    if (Buffer.byteLength(text) > 256 * 1024) return null;
    const doc: unknown = parse(text, { maxAliasCount: 0, logLevel: "silent" });
    if (!mapping(doc) || !mapping(doc.jobs)) return null;
    const on = doc.on;
    const events = mapping(on) ? Object.keys(on) : Array.isArray(on) ? on : [on];
    if (!events.length || !events.every((x) => typeof x === "string" && /^[a-z_]+$/.test(x)))
      return null;
    const dispatch = mapping(on) ? on.workflow_dispatch : null;
    const inputs = mapping(dispatch) && mapping(dispatch.inputs) ? dispatch.inputs : {};
    const requiredString = (value: unknown) =>
      mapping(value) && value.required === true && value.type === "string";
    const requiredDispatchInputs = Object.entries(inputs).flatMap(([name, value]) =>
      mapping(value) &&
      value.required === true &&
      !["string", "boolean", "number"].includes(typeof value.default)
        ? [name]
        : [],
    );
    const jobs = [];
    let sensitive = /\bsecrets\s*[.[]|\bwrite(-all)?\b|\binherit\b/i.test(text);
    for (const [id, job] of Object.entries(doc.jobs)) {
      if (!mapping(job) || !/^[A-Za-z_][\w-]*$/.test(id)) return null;
      sensitive ||= "environment" in job || "uses" in job;
      const runs = job["runs-on"];
      const runners = (Array.isArray(runs) ? runs : [runs]).map((x) =>
        typeof x === "string" && /^[\w.-]{1,80}$/.test(x) ? x : "dynamic",
      );
      const name = typeof job.name === "string" ? job.name : undefined;
      const candidateMarker =
        Array.isArray(job.steps) &&
        job.steps.some(
          (step) =>
            mapping(step) &&
            typeof step.name === "string" &&
            /^HexyBot verified \$\{\{\s*inputs\.candidate_sha\s*\}\} attempt \$\{\{\s*github\.run_attempt\s*\}\}$/.test(
              step.name,
            ) &&
            typeof step.run === "string" &&
            (step["continue-on-error"] === undefined || step["continue-on-error"] === false),
        );
      jobs.push({
        id,
        runners,
        ...(name ? { name } : {}),
        ...(candidateMarker ? { candidateMarker } : {}),
      });
    }
    return {
      events,
      candidateInput: requiredString(inputs.candidate_sha),
      ...(requiredDispatchInputs.length ? { requiredDispatchInputs } : {}),
      ...(requiredString(inputs.sha) && requiredDispatchInputs.every((key) => key === "sha")
        ? { releaseInput: true }
        : {}),
      sensitive,
      jobs,
    };
  } catch {
    return null;
  }
}

export async function workflowIds(get: (path: string) => Promise<unknown>, head: string) {
  ok(/^[0-9a-f]{40}$/.test(head));
  const files = await get(`/contents/.github/workflows?ref=${head}`);
  const workflows = object(await get("/actions/workflows?per_page=100")).workflows;
  ok(Array.isArray(files) && files.length < 1000 && Array.isArray(workflows));
  const result = new Map<string, number>();
  for (const row of workflows.map(object)) {
    if (row.state !== "active") continue;
    ok(positiveId(row.id) && typeof row.path === "string");
    const matches = files.filter((f) => f.type === "file" && f.path === row.path);
    if (matches.length !== 1) continue;
    const key = JSON.stringify([row.path, matches[0].sha]);
    ok(!result.has(key));
    result.set(key, row.id);
  }
  return (path: string, sha: string) => result.get(JSON.stringify([path, sha]));
}
