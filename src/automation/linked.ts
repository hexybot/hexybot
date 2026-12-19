import { digest, riskyText } from "../core.ts";
import { follow } from "../follow.ts";
import { object, requireValue as ok, positiveId, Rest, sameName } from "../github/rest.ts";
import { dispatch, issueVersion } from "./dispatch.ts";
import { designNode } from "./figma.ts";
import { prerequisiteText } from "./issue-style.ts";
import { type Limits, limits } from "./limits.ts";
import type { Queue } from "./queue.ts";

const name = (v: unknown): v is string =>
  typeof v === "string" && /^[a-z][a-z0-9_-]{0,39}$/.test(v);
function ids(input: unknown): string[] {
  ok(
    Array.isArray(input) &&
      input.length <= 256 &&
      input.every(name) &&
      new Set(input).size === input.length,
  );
  return input;
}
export function trackingConfig(input: unknown, rootId: number) {
  const values = limits(input);
  const templates = object(input ?? {}).templates ?? [];
  ok(Array.isArray(templates) && templates.length <= 32);
  const labels = new Set<string>();
  return {
    ...values,
    templates: templates.map((raw) => {
      const { label, steps, gates } = object(raw);
      ok(
        typeof label === "string" &&
          label.length > 0 &&
          label.length <= 80 &&
          !labels.has(label) &&
          Object.keys(raw).length === 3,
      );
      labels.add(label);
      const sample = plan({ issue: Number.MAX_SAFE_INTEGER, steps, gates }, rootId, values);
      ok(sample.steps.every((s) => !s.peer && !("create" in s)));
      return { label, steps, gates };
    }),
  };
}
export function linkedConfig(input: unknown, rootId: number, capacity: Limits = limits()) {
  if (!Array.isArray(input)) return plan(input, rootId, capacity);
  ok(input.length && input.length <= capacity.maxPlans);
  const plans = input.map((v) => plan(v, rootId, capacity));
  ok(
    new Set(plans.map((v) => v.issue)).size === plans.length &&
      plans.reduce((sum, p) => sum + p.steps.length, 0) <= capacity.maxSteps,
  );
  validateGraph(plans, rootId);
  return plans;
}
type Plan = ReturnType<typeof plan>;
function validateGraph(plans: Plan[], rootId: number) {
  // The steps are topologically sorted. Walk backwards to include indirect gates.
  const dependencies = new Map<number, number[]>();
  for (const root of plans) {
    const required = new Set(root.gates);
    const parents: number[] = [];
    for (const step of root.steps.toReversed()) {
      if (!required.has(step.id)) continue;
      for (const id of step.needs) required.add(id);
      if (step.repoId === rootId && "ticket" in step) parents.push(step.ticket);
    }
    dependencies.set(root.issue, parents);
  }
  const visiting = new Set<number>();
  function visit(issue: number) {
    ok(!visiting.has(issue));
    visiting.add(issue);
    for (const dependency of dependencies.get(issue) ?? []) visit(dependency);
    visiting.delete(issue);
    dependencies.delete(issue);
  }
  for (const root of plans) visit(root.issue);
}
export function plans(q: Queue, dueOnly = false) {
  const value = q.p.linked;
  return [...(Array.isArray(value) ? value : value ? [value] : []), ...q.storedPlans(dueOnly)];
}
export function addPlan(q: Queue, input: unknown) {
  ok(!q.p.securityUpdate && !q.p.codeFix);
  const entry = plan(input, q.p.repoId, q.p.tracking);
  return q.storePlan(entry, () => {
    const all = plans(q);
    const existing = all.find((p) => p.issue === entry.issue);
    if (existing) {
      ok(digest(existing) === digest(entry));
      return false;
    }
    const active = all.filter((p) => !q.snapshot(p.issue).archived);
    ok(
      active.length < q.p.tracking.maxPlans &&
        active.reduce((n, p) => n + p.steps.length, entry.steps.length) <= q.p.tracking.maxSteps,
    );
    validateGraph([...all, entry], q.p.repoId);
    return true;
  });
}
export function plan(input: unknown, rootId: number, capacity: Limits = limits()) {
  ok(Object.keys(object(input)).every((k) => ["issue", "steps", "gates"].includes(k)));
  const { issue, steps, gates } = object(input);
  ok(
    positiveId(issue) &&
      Array.isArray(steps) &&
      steps.length &&
      steps.length <= Math.min(capacity.stepsPerPlan, capacity.maxSteps),
  );
  const targets = new Set([`${rootId}/${issue}`]);
  const nodes = steps.map((raw) => {
    const {
      id,
      repo,
      repoId,
      pr,
      branch,
      needs,
      checks,
      create,
      dispatch: peer,
      issue: ticket,
      owners = [],
      reviewers = [],
      approvals = 0,
    } = object(raw);
    ok(
      name(id) &&
        typeof repo === "string" &&
        /^[a-z0-9-]+\/[a-z0-9_-][a-z0-9._-]*$/i.test(repo) &&
        positiveId(repoId),
    );
    ok([pr, ticket, create].filter((x) => x !== undefined).length === 1);
    ok(
      Object.keys(raw).every((k) =>
        [
          "id",
          "repo",
          "repoId",
          "needs",
          "issue",
          "create",
          "dispatch",
          "pr",
          "checks",
          "branch",
          "owners",
          "reviewers",
          "approvals",
        ].includes(k),
      ),
    );
    const key = `${repoId}/${pr ?? ticket ?? id}`;
    ok(!targets.has(key));
    targets.add(key);
    ok(peer === undefined || (positiveId(peer) && repoId !== rootId && pr === undefined));
    const base = { id, repo, repoId, needs: ids(needs), peer };
    if (create !== undefined) {
      const { title, body, backlink = false } = object(create);
      ok(
        typeof backlink === "boolean" &&
          Object.keys(object(create)).every((k) => ["title", "body", "backlink"].includes(k)),
      );
      ok(
        typeof title === "string" &&
          title.trim() &&
          title.length <= 150 &&
          typeof body === "string" &&
          body.length <= 3000 &&
          !riskyText.test(`${title} ${body}`),
      );
      return { ...base, create: { title, body }, ...(backlink ? { backlink } : {}) };
    }
    if (ticket !== undefined) {
      ok(positiveId(ticket));
      return { ...base, ticket };
    }
    ok(
      [owners, reviewers].every(
        (group) => Array.isArray(group) && group.length <= 100 && group.every(positiveId),
      ) &&
        Array.isArray(owners) &&
        Array.isArray(reviewers) &&
        typeof approvals === "number" &&
        Number.isInteger(approvals) &&
        approvals >= 0 &&
        approvals <= new Set(owners).size &&
        positiveId(pr) &&
        typeof branch === "string" &&
        /^[\w./-]{1,150}$/.test(branch) &&
        Array.isArray(checks) &&
        checks.length &&
        checks.length <= 20,
    );
    return {
      ...base,
      pr,
      owners,
      reviewers,
      approvals,
      branch,
      checks: checks.map((c) => {
        const { app, name } = object(c);
        ok(positiveId(app) && typeof name === "string" && name.trim());
        return { app, name };
      }),
    };
  });
  const seen = new Set<string>();
  const sorted: typeof nodes = [];
  while (sorted.length < nodes.length) {
    const next = nodes.find((n) => !seen.has(n.id) && n.needs.every((k) => seen.has(k)));
    ok(next);
    seen.add(next.id);
    sorted.push(next);
  }
  const required = ids(gates);
  ok(required.every((k) => seen.has(k)));
  return { issue, steps: sorted, gates: required };
}
type Node = ReturnType<typeof plan>["steps"][number];
function identity(q: Queue, n: Node, root: number) {
  return digest([q.p.tenant, root, n.id, n.repoId]);
}
function reader(env: NodeJS.ProcessEnv, id: number) {
  const token = env[`HEXYBOT_READ_${id}`];
  ok(token);
  return token;
}
async function observe(
  q: Queue,
  n: Node,
  parent: number,
  env: NodeJS.ProcessEnv,
  request: typeof fetch,
) {
  const token = reader(env, n.repoId);
  const api = new Rest(token, request);
  const root = `/repos/${n.repo}`;
  if (!("pr" in n)) {
    const number = "ticket" in n ? n.ticket : q.linkedIssue(identity(q, n, parent));
    if (!number) return { action: "needs-issue" };
    const repo = object((await api.json(root)).data);
    ok(repo.id === n.repoId && sameName(repo.full_name, n.repo));
    const ticket = object((await api.json(`${root}/issues/${number}`)).data);
    ok(ticket.number === number && !ticket.pull_request);
    return {
      number,
      ...(n.peer && ticket.state === "open" ? { version: issueVersion(ticket) } : {}),
      action:
        ticket.state === "closed" && ticket.state_reason === "completed"
          ? "completed"
          : ticket.state === "open"
            ? "open"
            : "closed",
    };
  }
  const pull = object((await api.json(`${root}/pulls/${n.pr}`)).data);
  const base = object(pull.base),
    head = object(pull.head);
  ok(
    pull.number === n.pr &&
      object(base.repo).id === n.repoId &&
      typeof base.ref === "string" &&
      typeof head.sha === "string" &&
      /^[a-f0-9]{40}$/.test(head.sha),
  );
  const info = { number: n.pr, sha: head.sha };
  if (pull.state === "closed")
    return { ...info, action: pull.merged === true && base.ref === n.branch ? "merged" : "closed" };
  ok(pull.state === "open" && pull.merged === false);

  const result = await follow(
    n.repo,
    n.pr,
    token,
    { owners: n.owners, reviewers: n.reviewers, approvals: n.approvals, checks: n.checks },
    request,
    { repoId: n.repoId, branch: base.ref, sha: head.sha, tracked: [n.pr] },
  );
  return base.ref === n.branch
    ? { ...info, action: result.step }
    : { ...info, action: "retarget", review: result.step };
}
export async function pilot(q: Queue, env: NodeJS.ProcessEnv, request: typeof fetch = fetch) {
  ok(!q.stopped());
  const checked = [];
  for (const plan of plans(q)) {
    for (const node of plan.steps) {
      if (!node.peer) continue;
      const info = await observe(q, node, plan.issue, env, request);
      ok("version" in info && info.version && info.number);
      await dispatch(
        q,
        plan.issue,
        node.peer,
        node.repoId,
        info.number,
        info.version,
        env,
        request,
        () => true,
        true,
      );
      checked.push({ root: plan.issue, step: node.id });
    }
  }
  let figma = false;
  for (const d of q.p.diagnostics ?? []) {
    if ("node" in d && typeof d.node === "string" && typeof d.file === "string") {
      await designNode(q.p, d.file, d.node, env, request);
      figma = true;
    }
  }
  ok(checked.length || figma);
  return { checked, figma };
}
// A signed webhook is a scheduling hint only. Observe the actual state via GitHub.
export function hint(q: Queue, event: string, data: Record<string, unknown>) {
  if (
    q.stopped() ||
    ![
      "issues",
      "issue_dependencies",
      "issue_relates_to",
      "sub_issues",
      "workflow_run",
      "workflow_job",
      "pull_request",
      "pull_request_review",
      "pull_request_review_comment",
      "pull_request_review_thread",
      "check_run",
      "check_suite",
      "status",
      "push",
    ].includes(event)
  )
    return false;
  const repo = object(data.repository);
  // A relationship can carry a second issue from a different repository.
  // GitHub sends separate deliveries for cross-repository "relates to" links.
  const fields =
    event === "issue_dependencies"
      ? ["blocked_issue", "blocking_issue"]
      : event === "sub_issues"
        ? ["parent_issue", "sub_issue"]
        : event === "issue_relates_to"
          ? ["issue", "related_issue"]
          : [];
  const numbers = new Set<number>();
  for (const field of fields) {
    if (!data[field]) continue;
    const peer = data[field + "_repo"];
    if (peer && object(peer).id !== repo.id) continue;
    const issue = object(data[field]);
    if (
      issue.repository_url &&
      !sameName(issue.repository_url, `https://api.github.com/repos/${repo.full_name}`)
    )
      continue;
    if (positiveId(issue.number)) numbers.add(issue.number);
  }
  const issueEvent = event === "issues" || fields.length > 0;
  const pullEvent = event.startsWith("pull_request");
  const item = object(
    event === "issues"
      ? data.issue
      : pullEvent
        ? data.pull_request
        : fields.length || event === "push" || event === "status"
          ? {}
          : data[event],
  );
  const number = item.number;
  if ((event === "issues" || pullEvent) && positiveId(number)) numbers.add(number);
  const sha = item.head_sha ?? data.sha ?? data.after;
  const local =
    object(data.installation ?? {}).id === q.p.installation &&
    repo.id === q.p.repoId &&
    sameName(repo.full_name, q.p.repo);
  if (
    local &&
    event === "issues" &&
    data.action === "opened" &&
    item.state === "open" &&
    positiveId(number) &&
    q.p.tracking.templates.length
  ) {
    const user = object(item.user),
      sender = object(data.sender);
    if (
      user.type === "User" &&
      positiveId(user.id) &&
      sender.id === user.id &&
      sender.type === "User" &&
      q.p.owners.includes(user.id)
    ) {
      const labels = Array.isArray(item.labels) ? item.labels.map((l) => object(l).name) : [];
      const matches = q.p.tracking.templates.filter((t) => labels.includes(t.label));
      ok(matches.length <= 1);
      const template = matches[0];
      if (template) addPlan(q, { issue: number, steps: template.steps, gates: template.gates });
    }
  }
  let matched = false;
  for (const plan of plans(q)) {
    const relevant = plan.steps.filter(
      (step) =>
        step.repoId === repo.id &&
        (repo.full_name === undefined || sameName(repo.full_name, step.repo)),
    );
    let hit = local && issueEvent && numbers.has(plan.issue);
    if (!hit && relevant.length) {
      const state = q.snapshot(plan.issue);
      if (state.archived && !issueEvent && event !== "pull_request") continue;
      const previous = state.report?.steps;
      hit = relevant.some((step) => {
        const observed = previous?.find((s: { id: string }) => s.id === step.id);
        if (issueEvent)
          return !("pr" in step) && numbers.has("ticket" in step ? step.ticket : observed?.number);
        if (numbers.size) return "pr" in step && numbers.has(step.pr);
        if (!("pr" in step)) return false;
        if (event === "push")
          return (
            data.ref === `refs/heads/${step.branch}` ||
            (typeof sha === "string" && observed?.sha === sha)
          );
        return typeof sha === "string" && observed?.sha === sha;
      });
    }
    if (hit) {
      q.wake(plan.issue);
      matched = true;
    }
  }
  return matched;
}

type Observations = Map<string, ReturnType<typeof observe>>;
function budgeted(q: Queue, request: typeof fetch): typeof fetch {
  return (url, init) => {
    if (new URL(String(url)).origin === "https://api.github.com") q.trackingRead();
    return request(url, init);
  };
}
export async function duePlans(
  q: Queue,
  env: NodeJS.ProcessEnv,
  request: typeof fetch = fetch,
  current: () => boolean = () => true,
) {
  return refreshPlans(q, env, request, current, true);
}
export async function refreshPlans(
  q: Queue,
  env: NodeJS.ProcessEnv,
  request: typeof fetch = fetch,
  current: () => boolean = () => true,
  dueOnly = false,
  send = true,
) {
  const reports = [];
  const cache: Observations = new Map();
  const candidates = plans(q, dueOnly)
    .map((plan) => ({ plan, state: q.snapshot(plan.issue) }))
    .filter(({ state }) => !dueOnly || (!state.archived && state.nextAt <= Date.now()))
    .sort((a, b) => a.state.nextAt - b.state.nextAt);
  for (const { plan, state } of candidates) {
    ok(current() && !q.stopped());
    reports.push(
      await track(q, env, request, plan.issue, send ? current : undefined, {
        cache,
        plan,
        previous: state,
      }),
    );
  }
  return reports;
}
export async function track(
  q: Queue,
  env: NodeJS.ProcessEnv,
  request: typeof fetch = fetch,
  root?: number,
  send?: () => boolean,
  batch?: { cache: Observations; plan: Plan; previous: ReturnType<Queue["snapshot"]> },
) {
  request = budgeted(q, request);
  const cache = batch?.cache ?? new Map<string, ReturnType<typeof observe>>();
  const plan = batch?.plan ?? plans(q).find((p) => p.issue === (root ?? q.singleRoot()));
  ok(plan && !q.stopped());
  const previous = batch?.previous ?? q.snapshot(plan.issue);
  const fresh = () => {
    const latest = q.snapshot(plan.issue);
    return latest.generation === previous.generation && latest.sequence === previous.sequence;
  };
  const done = new Set<string>();
  const steps = [];
  for (const node of plan.steps) {
    const blockedBy = node.needs.filter((k) => !done.has(k));
    const { id, needs, ...target } = node;
    const key = "create" in node ? identity(q, node, plan.issue) : digest(target);
    let observation = cache.get(key);
    if (!observation) {
      observation = observe(q, node, plan.issue, env, request);
      cache.set(key, observation);
    }
    const info = await observation.catch(() => ({ action: "unavailable" }));
    if (!blockedBy.length && ["merged", "completed"].includes(info.action)) done.add(node.id);
    let delivery: string | undefined;
    if (node.peer && !blockedBy.length && "version" in info && info.version && info.number) {
      const last = previous.report?.steps.find((s: { id: string }) => s.id === node.id);
      if (last?.version === info.version) delivery = last.delivery;
      if (send && delivery !== "accepted") {
        try {
          await dispatch(
            q,
            plan.issue,
            node.peer,
            node.repoId,
            info.number,
            info.version,
            env,
            request,
            () => send() && fresh(),
          );
          delivery = "accepted";
        } catch {
          delivery = "failed";
        }
      }
    }
    steps.push({ id: node.id, repoId: node.repoId, blockedBy, ...info, delivery });
  }
  const status =
    done.size === steps.length
      ? plan.steps.some((n) => "pr" in n)
        ? "merged"
        : "completed"
      : steps.some(
            (s) =>
              s.blockedBy.length ||
              s.delivery === "failed" ||
              [
                "closed",
                "unavailable",
                "needs-issue",
                "fix-ci",
                "resolve-conflict",
                "retarget",
                "changes-requested",
              ].includes(s.action),
          )
        ? "blocked"
        : "pending";
  const report = {
    issue: plan.issue,
    status,
    steps,
    gatesPassed: plan.gates.every((k) => done.has(k)),
  };
  ok(!send || send());
  if (!fresh()) return { ...report, gatesPassed: false, status: "superseded" };
  q.recordSnapshot(previous, report);
  return report;
}

export async function prerequisite(
  q: Queue,
  id: string,
  approval: string | undefined,
  env: NodeJS.ProcessEnv,
  request: typeof fetch = fetch,
): Promise<{ approval?: string; number?: number; preview?: object }> {
  const parts = id.split("/");
  ok(parts.length <= 2);
  const root = parts.length === 2 ? Number(parts.shift()) : q.singleRoot();
  id = parts[0] ?? "";
  const p = q.p,
    plan = plans(q).find((v) => v.issue === root),
    n = plan?.steps.find((s) => s.id === id);
  ok(plan && n && "create" in n && !q.stopped());
  const key = identity(q, n, plan.issue);
  const number = q.linkedIssue(key);
  if (number) return { number };
  const parent = new Rest(reader(env, p.repoId), request);
  const source = object((await parent.json(`/repos/${p.repo}`)).data);
  ok(source.id === p.repoId && sameName(source.full_name, p.repo));
  const issue = object((await parent.json(`/repos/${p.repo}/issues/${plan.issue}`)).data);
  ok(
    issue.number === plan.issue &&
      issue.state === "open" &&
      !issue.pull_request &&
      typeof issue.updated_at === "string",
  );
  const path = `/repos/${n.repo}`;
  const destination = new Rest(reader(env, n.repoId), request);
  const target = object((await destination.json(path)).data);
  ok(target.id === n.repoId && sameName(target.full_name, n.repo));
  if (n.backlink) ok(source.visibility === "public" && target.visibility === "public");
  const formatted = await prerequisiteText(n.create, path, target.default_branch, destination);
  const create = n.backlink
    ? {
        ...formatted,
        body: `${formatted.body}\n\nBlocks https://github.com/${p.repo}/issues/${plan.issue}`,
      }
    : formatted;
  const preview = {
    parent: plan.issue,
    revision: issue.updated_at,
    repo: n.repo,
    ...create,
    content: digest([create.title, create.body]),
  };
  const expected = q.sign(digest([key, preview]).slice(0, 32));
  if (approval === undefined) return { approval: expected, preview };
  const token = env[`HEXYBOT_ISSUES_${n.repoId}`];
  ok(token && approval === expected);
  q.reserveIssue(key);
  const response = await request(`https://api.github.com${path}/issues`, {
    method: "POST",
    redirect: "error",
    signal: AbortSignal.timeout(15000),
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify(create),
  });
  ok(response.status === 201);
  const created = object(await response.json()).number;
  ok(positiveId(created));
  q.saveIssue(key, created);
  q.wake(plan.issue);
  return { number: created };
}
