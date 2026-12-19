import { github, type Repository } from "../sources/github.ts";
import { GitHubStatusError, object, requireValue as ok, positiveId } from "./rest.ts";

type Scope = Repository & {
  pull: number;
  issue?: number;
  scenario?: string;
  chromatic?: unknown;
  base: string;
  head: string;
};
const sha = (value: unknown): value is string =>
  typeof value === "string" && /^[a-f0-9]{40}$/.test(value);
const count = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

export function designTarget(scope: Repository, token: string, request: typeof fetch = fetch) {
  const api = github(scope, token, request);
  async function revisions(pull: number, defaultBaseOnly = false) {
    ok(positiveId(pull));
    const repo = object(await api.get(""));
    ok(
      repo.id === scope.repoId &&
        repo.full_name === scope.repo &&
        repo.private === true &&
        repo.visibility === "private" &&
        repo.archived === false,
    );
    const pr = object(await api.get(`/pulls/${pull}`));
    const base = object(pr.base),
      head = object(pr.head);
    ok(
      pr.state === "open" &&
        pr.number === pull &&
        object(base.repo).id === scope.repoId &&
        object(head.repo).id === scope.repoId &&
        sha(base.sha) &&
        sha(head.sha),
    );
    if (defaultBaseOnly) {
      ok(typeof repo.default_branch === "string" && base.ref === repo.default_branch);
      const current = object(await api.get(`/commits/${encodeURIComponent(repo.default_branch)}`));
      ok(current.sha === base.sha);
    }
    return { base: base.sha, head: head.sha };
  }
  return { api, revisions };
}

function observation(input: unknown) {
  const { overflow, errors, accessibility = [] } = object(input);
  ok(typeof overflow === "boolean" && count(errors));
  ok(
    Array.isArray(accessibility) &&
      accessibility.length <= 200 &&
      accessibility.every((id) => typeof id === "string" && /^[a-z0-9-]{1,80}$/.test(id)),
  );
  return { overflow, errors, accessibility: accessibility as string[] };
}

export async function chromaticEvidence(
  get: (path: string) => Promise<unknown>,
  head: string,
  config: unknown,
) {
  const { project, producer } = object(typeof config === "string" ? JSON.parse(config) : config);
  ok(
    sha(head) &&
      positiveId(producer) &&
      typeof project === "string" &&
      /^[a-zA-Z0-9-]{1,64}$/.test(project),
  );
  const names = new Set(["UI Tests", "UI Review"]);
  const states = new Set(["pending", "success", "failure", "error"]);
  const result = [];
  for (const status of objectList(await get(`/commits/${head}/statuses?per_page=100`))) {
    const { context, state, target_url } = status;
    if (
      typeof context !== "string" ||
      !names.has(context) ||
      !status.creator ||
      object(status.creator).id !== producer ||
      typeof state !== "string" ||
      !states.has(state) ||
      typeof target_url !== "string"
    )
      continue;
    const url = URL.parse(target_url);
    if (
      url?.protocol !== "https:" ||
      !["www.chromatic.com", "chromatic.com"].includes(url.host) ||
      url.username ||
      url.password ||
      !["/build", "/review"].includes(url.pathname) ||
      url.searchParams.get("appId") !== project
    )
      continue;
    const number = url.searchParams.get("number") ?? "";
    if (!/^[1-9][0-9]{0,15}$/.test(number)) continue;
    names.delete(context);
    result.push({
      name: context,
      state,
      url: `${url.origin}${url.pathname}?appId=${project}&number=${number}`,
    });
  }
  return result;
}

async function verifiedArtifact(
  get: (path: string) => Promise<unknown>,
  scope: Scope,
  input: unknown,
) {
  const { run, attempt, artifact } = object(input);
  ok(positiveId(run) && positiveId(attempt) && positiveId(artifact));
  const media = object(await get(`/actions/artifacts/${artifact}`));
  const workflow = object(media.workflow_run);
  const expiry = Date.parse(String(media.expires_at));
  ok(
    media.id === artifact &&
      media.name === `hexybot-design-${scope.pull}-${attempt}` &&
      media.expired === false &&
      expiry > Date.now() &&
      workflow.id === run &&
      workflow.repository_id === scope.repoId,
  );
  return {
    url: `https://github.com/${scope.repo}/actions/runs/${run}/artifacts/${artifact}`,
    expiry,
  };
}

function measurements(input: unknown) {
  const { width, height, changedPixels } = object(input);
  ok(
    positiveId(width) &&
      width >= 240 &&
      width <= 2560 &&
      positiveId(height) &&
      height >= 240 &&
      height <= 2560 &&
      count(changedPixels) &&
      changedPixels <= width * height,
  );
  return {
    width,
    height,
    changedPixels,
    before: observation(object(input).before),
    after: observation(object(input).after),
  };
}

export async function publishDesignGate(
  scope: Scope,
  input: unknown,
  config: unknown,
  token: string,
  request: typeof fetch = fetch,
) {
  const policy = object(config);
  const { scenario, noNewOverflow, noNewBrowserErrors, maxChangedPixels } = policy;
  ok(
    Object.keys(policy).every((key) =>
      ["scenario", "noNewOverflow", "noNewBrowserErrors", "maxChangedPixels"].includes(key),
    ) &&
      typeof scenario === "string" &&
      /^[a-z0-9][a-z0-9-]{0,39}$/.test(scenario) &&
      (noNewOverflow === undefined || typeof noNewOverflow === "boolean") &&
      (noNewBrowserErrors === undefined || typeof noNewBrowserErrors === "boolean") &&
      (maxChangedPixels === undefined || count(maxChangedPixels)) &&
      (noNewOverflow || noNewBrowserErrors || maxChangedPixels !== undefined),
  );
  if (scope.scenario !== scenario) return;
  const { before, after, changedPixels } = measurements(input);
  const failures = [];
  if (noNewOverflow && !before.overflow && after.overflow)
    failures.push("New horizontal overflow.");
  if (noNewBrowserErrors && after.errors > before.errors)
    failures.push("More browser errors than the baseline.");
  if (count(maxChangedPixels) && changedPixels > maxChangedPixels) {
    failures.push(
      `${changedPixels} pixels changed, exceeding the approved limit of ${maxChangedPixels}.`,
    );
  }
  const { api, revisions } = designTarget(scope, token, request);
  const fresh = async () => {
    const current = await revisions(scope.pull, true);
    ok(current.base === scope.base && current.head === scope.head);
  };
  await fresh();
  const { url } = await verifiedArtifact(api.get, scope, input);
  const name = "HexyBot design gate";
  const externalId = `hexybot-design-gate-v1:${scope.head}`;
  const query = new URLSearchParams({ check_name: name, filter: "all", per_page: "100" });
  const checkRuns = object(await api.get(`/commits/${scope.head}/check-runs?${query}`)).check_runs;
  const matches = objectList(checkRuns).filter(
    (run) =>
      run.name === name &&
      run.head_sha === scope.head &&
      run.external_id === externalId &&
      run.app &&
      object(run.app).slug === "github-actions",
  );
  ok(matches.length <= 1);
  const previous = matches[0];
  if (previous) ok(positiveId(previous.id));
  await fresh();

  const path = previous ? `/check-runs/${previous.id}` : "/check-runs";
  const result = await request(`https://api.github.com/repos/${scope.repo}${path}`, {
    method: previous ? "PATCH" : "POST",
    redirect: "error",
    signal: AbortSignal.timeout(15_000),
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      name,
      ...(!previous && { head_sha: scope.head }),
      external_id: externalId,
      details_url: url,
      status: "completed",
      conclusion: failures.length ? "failure" : "success",
      output: {
        title: `Design gate for ${scenario}`,
        summary: [
          `Compared base \`${scope.base}\` with head \`${scope.head}\`.`,
          ...(failures.length
            ? failures.map((failure) => `- ${failure}`)
            : ["The configured assertions passed."]),
          `[Download the verified browser evidence](${url}).`,
        ].join("\n\n"),
      },
    }),
  });
  await result.body?.cancel();
  if (result.status !== (previous ? 200 : 201)) {
    throw new GitHubStatusError(result.status, "design gate write");
  }
}

export async function publishEvidence(
  scope: Scope,
  input: unknown,
  token: string,
  request: typeof fetch = fetch,
) {
  const { api, revisions } = designTarget(scope, token, request);
  const { files = [] } = object(input);
  const mediaNames = new Map([
    ["after.webm", "head recording"],
    ["trace.zip", "head trace"],
    ["comparison.svg", "comparison chart"],
  ]);
  ok(
    Array.isArray(files) &&
      files.length <= mediaNames.size &&
      new Set(files).size === files.length &&
      files.every((name) => mediaNames.has(name)),
  );
  ok(scope.issue === undefined || (positiveId(scope.issue) && scope.issue !== scope.pull));
  ok(scope.scenario === undefined || /^[a-z0-9][a-z0-9-]{0,39}$/.test(scope.scenario));
  const { width, height, changedPixels, before, after } = measurements(input);
  const fresh = async () => {
    const current = await revisions(scope.pull);
    ok(current.base === scope.base && current.head === scope.head);
  };
  const checkIssue = async () => {
    if (scope.issue === undefined) return;
    const issue = object(await api.get(`/issues/${scope.issue}`));
    ok(issue.number === scope.issue && issue.state === "open" && !issue.pull_request);
  };
  await fresh();
  await checkIssue();

  const { url, expiry } = await verifiedArtifact(api.get, scope, input);

  const chromatic =
    scope.chromatic === undefined
      ? undefined
      : await chromaticEvidence(api.get, scope.head, scope.chromatic).catch(() => null);
  const yesNo = (value: boolean) => (value ? "Yes" : "No");
  const result = [
    `### HexyBot design review${scope.scenario ? ` · ${scope.scenario}` : ""}`,
    "",
    `Advisory browser evidence at **${width} × ${height}**. Base \`${scope.base}\`, head \`${scope.head}\`.`,
    "",
    "| Observation | Base | Head |",
    "| --- | --- | --- |",
    `| Horizontal overflow | ${yesNo(before.overflow)} | ${yesNo(after.overflow)} |`,
    `| Browser errors | ${before.errors} | ${after.errors} |`,
    `| Automated accessibility rules triggered | ${before.accessibility.join(", ") || "None"} | ${after.accessibility.join(", ") || "None"} |`,
    "",
    `${changedPixels} pixels changed. Review the affected UI before accepting a visual change.`,
    "",
    `[Download screenshots, diff and report](${url}) · Expires ${new Date(expiry).toISOString().slice(0, 10)}.`,
    ...(files.length
      ? [`Also includes ${files.map((name) => mediaNames.get(name)).join(", ")}.`]
      : []),
    ...(chromatic === null ? ["", "Chromatic status unavailable."] : []),
    ...(chromatic
      ? [
          "",
          ...(chromatic.length
            ? chromatic.map(({ name, state, url }) => `- [Chromatic ${name}](${url}) · ${state}`)
            : ["No matching Chromatic status for this revision."]),
        ]
      : []),
  ].join("\n");
  const marker = `<!-- hexybot-design-v1 pr-${scope.pull}${scope.scenario ? ` scenario-${scope.scenario}` : ""} -->`;

  async function upsert(number: number, body: string) {
    const list = objectList(await api.get(`/issues/${number}/comments?per_page=100`));
    const matches = list.filter((comment) => {
      const user = comment.user ? object(comment.user) : undefined;
      return (
        user &&
        user.login === "github-actions[bot]" &&
        user.type === "Bot" &&
        typeof comment.body === "string" &&
        comment.body.startsWith(`${marker}\n`)
      );
    });
    ok(matches.length <= 1);
    const previous = matches[0];
    if (previous?.body === body) return;
    if (previous) ok(positiveId(previous.id));
    if (number === scope.issue) await checkIssue();
    await fresh();
    const path = previous ? `/issues/comments/${previous.id}` : `/issues/${number}/comments`;
    const response = await request(`https://api.github.com/repos/${scope.repo}${path}`, {
      method: previous ? "PATCH" : "POST",
      redirect: "error",
      signal: AbortSignal.timeout(15_000),
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ body }),
    });
    await response.body?.cancel();
    if (response.status !== (previous ? 200 : 201)) {
      throw new GitHubStatusError(response.status, "design evidence comment write");
    }
  }
  await upsert(
    scope.pull,
    `${marker}\n${result}${scope.issue ? `\n\nLinked issue #${scope.issue}.` : ""}`,
  );
  if (scope.issue)
    await upsert(scope.issue, `${marker}\nEvidence from PR #${scope.pull}.\n\n${result}`);
}

function objectList(input: unknown) {
  ok(Array.isArray(input));
  return input.map(object);
}
