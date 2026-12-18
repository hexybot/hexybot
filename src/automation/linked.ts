import { digest, riskyText } from "../core.ts";
import { follow } from "../follow.ts";
import { object, requireValue as ok, positiveId, Rest, sameName } from "../github/rest.ts";
import type { Queue } from "./queue.ts";

const name = (v: unknown): v is string =>
  typeof v === "string" && /^[a-z][a-z0-9_-]{0,39}$/.test(v);
function ids(input: unknown): string[] {
  ok(
    Array.isArray(input) &&
      input.length <= 16 &&
      input.every(name) &&
      new Set(input).size === input.length,
  );
  return input;
}
export function plan(input: unknown, rootId: number) {
  ok(Object.keys(object(input)).every((k) => ["issue", "steps", "gates"].includes(k)));
  const { issue, steps, gates } = object(input);
  ok(positiveId(issue) && Array.isArray(steps) && steps.length && steps.length <= 16);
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
    const base = { id, repo, repoId, needs: ids(needs) };
    if (create !== undefined) {
      const { title, body } = object(create);
      ok(
        typeof title === "string" &&
          title.trim() &&
          title.length <= 150 &&
          typeof body === "string" &&
          body.length <= 3000 &&
          !riskyText.test(`${title} ${body}`),
      );
      return { ...base, create: { title, body } };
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
function identity(q: Queue, n: Node) {
  return digest([q.p.tenant, q.p.linked?.issue, n.id, n.repoId]);
}
function reader(env: NodeJS.ProcessEnv, id: number) {
  const token = env[`HEXYBOT_READ_${id}`];
  ok(token);
  return token;
}
async function observe(q: Queue, n: Node, env: NodeJS.ProcessEnv, request: typeof fetch) {
  const token = reader(env, n.repoId);
  const api = new Rest(token, request);
  const root = `/repos/${n.repo}`;
  if (!("pr" in n)) {
    const number = "ticket" in n ? n.ticket : q.linkedIssue(identity(q, n));
    if (!number) return { action: "needs-issue" };
    const repo = object((await api.json(root)).data);
    ok(repo.id === n.repoId && sameName(repo.full_name, n.repo));
    const ticket = object((await api.json(`${root}/issues/${number}`)).data);
    ok(ticket.number === number && !ticket.pull_request);
    return {
      number,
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
export async function track(q: Queue, env: NodeJS.ProcessEnv, request: typeof fetch = fetch) {
  const plan = q.p.linked;
  ok(plan && !q.stopped());
  const previous = q.snapshot();
  const done = new Set<string>();
  const steps = [];
  for (const node of plan.steps) {
    const blockedBy = node.needs.filter((k) => !done.has(k));
    const info = await observe(q, node, env, request).catch(() => ({ action: "unavailable" }));
    if (!blockedBy.length && ["merged", "completed"].includes(info.action)) done.add(node.id);
    steps.push({ id: node.id, repoId: node.repoId, blockedBy, ...info });
  }
  const status =
    done.size === steps.length
      ? plan.steps.some((n) => "pr" in n)
        ? "merged"
        : "completed"
      : steps.some(
            (s) =>
              s.blockedBy.length ||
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
  const p = q.p,
    plan = p.linked,
    n = plan?.steps.find((s) => s.id === id);
  ok(plan && n && "create" in n && !q.stopped());
  const key = identity(q, n);
  const number = q.linkedIssue(key);
  if (number) return { number };
  const root = new Rest(reader(env, p.repoId), request);
  const source = object((await root.json(`/repos/${p.repo}`)).data);
  ok(source.id === p.repoId && sameName(source.full_name, p.repo));
  const issue = object((await root.json(`/repos/${p.repo}/issues/${plan.issue}`)).data);
  ok(
    issue.number === plan.issue &&
      issue.state === "open" &&
      !issue.pull_request &&
      typeof issue.updated_at === "string",
  );
  const path = `/repos/${n.repo}`;
  const target = object((await new Rest(reader(env, n.repoId), request).json(path)).data);
  ok(target.id === n.repoId && sameName(target.full_name, n.repo));
  const preview = { parent: plan.issue, revision: issue.updated_at, repo: n.repo, ...n.create };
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
    body: JSON.stringify(n.create),
  });
  ok(response.status === 201);
  const created = object(await response.json()).number;
  ok(positiveId(created));
  q.saveIssue(key, created);
  return { number: created };
}
