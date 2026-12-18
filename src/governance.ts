import { follow } from "./follow.ts";
import { object, requireValue as ok, positiveId, Rest, sameName } from "./github/rest.ts";

type Context = {
  repo: string;
  id: number;
  sha: string;
  token: string;
  write: () => Promise<string>;
  enabled: boolean;
  checks: { name: string; app: number }[];
  request?: typeof fetch;
};
function api(c: Context) {
  const { repo, id, sha, token, request = fetch } = c;
  ok(
    /^[-\w]+\/[-\w.]+$/.test(repo) &&
      !repo.includes("..") &&
      positiveId(id) &&
      /^[a-f0-9]{40}$/.test(sha) &&
      token,
  );
  const root = `/repos/${repo}`;
  const rest = new Rest(token, request);
  async function get(path: string) {
    const r = await rest.json(root + path);
    ok(!r.next);
    return r.data;
  }
  async function branch() {
    const current = object(await get(""));
    ok(
      current.id === id &&
        sameName(current.full_name, repo) &&
        typeof current.default_branch === "string" &&
        /^[\w/-]+$/.test(current.default_branch),
    );
    return current.default_branch;
  }
  async function post(path: string, body: object) {
    ok(c.enabled === true);
    return request(`https://api.github.com${root}${path}`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${await c.write()}`,
        "Content-Type": "application/json",
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
      },
      redirect: "error",
      signal: AbortSignal.timeout(15000),
      body: JSON.stringify(body),
    });
  }
  async function tip(name: string) {
    ok(/^[\w/-]+$/.test(name) && !name.includes(".."));
    const ref = object(await get(`/git/ref/heads/${name}`));
    const target = object(ref.object);
    ok(
      ref.ref === `refs/heads/${name}` &&
        target.type === "commit" &&
        typeof target.sha === "string" &&
        /^[a-f0-9]{40}$/.test(target.sha),
    );
    return target.sha;
  }
  return { get, branch, post, tip };
}

export async function approveReview(
  c: Context & {
    pr: number;
    bot: number;
    paths: string[];
    reviewers: number[];
    owners: number[];
    approvals: number;
  },
) {
  const { get, branch, post, tip } = api(c);
  ok(
    positiveId(c.pr) &&
      positiveId(c.bot) &&
      c.approvals >= 1 &&
      c.paths.length > 0 &&
      c.paths.length <= 20 &&
      c.paths.every((p) => /^docs\/[\w/-]+\.md$/.test(p) && !p.includes("..")),
  );
  const path = `/pulls/${c.pr}`;
  const inspect = async () => {
    const main = await branch();
    const pr = object(await get(path)),
      author = object(pr.user),
      head = object(pr.head),
      base = object(pr.base);
    ok(
      pr.number === c.pr &&
        pr.draft === false &&
        pr.mergeable === true &&
        pr.state === "open" &&
        author.type === "User" &&
        author.id !== c.bot &&
        object(head.repo).id === c.id &&
        head.sha === c.sha &&
        object(base.repo).id === c.id &&
        base.ref === main &&
        base.sha === (await tip(main)),
    );
    ok(positiveId(pr.changed_files) && pr.changed_files <= c.paths.length);
    return { sha: base.sha, count: pr.changed_files };
  };
  const before = await inspect();
  const files = await get(`${path}/files?per_page=100`);
  ok(
    Array.isArray(files) &&
      files.length === before.count &&
      files.every((f) => f.status === "modified" && c.paths.includes(f.filename)),
  );
  const result = await follow(c.repo, c.pr, c.token, c, c.request);
  ok(result.sha === c.sha && result.step === "ready-for-human");
  const reviews = await get(`${path}/reviews?per_page=100`);
  ok(Array.isArray(reviews));
  if (reviews.some((r) => r.user?.id === c.bot && r.commit_id === c.sha && r.state === "APPROVED"))
    return "existing";
  ok(!reviews.some((r) => r.state === "CHANGES_REQUESTED"));
  ok((await inspect()).sha === before.sha);
  if (!c.enabled) return "eligible";
  const response = await post(`${path}/reviews`, {
    commit_id: c.sha,
    event: "APPROVE",
    body: "Approved under the documentation policy. I verified the allowed files, required reviews and checks for this revision.",
  });
  ok(response.status === 200);
  const review = object(await response.json());
  ok(review.commit_id === c.sha && review.state === "APPROVED");
  return "approved";
}

export async function release(c: Context & { workflow: number; path: string }) {
  const { get, branch, post, tip } = api(c);
  ok(
    positiveId(c.workflow) &&
      /^\.github\/workflows\/[\w-]+\.ya?ml$/.test(c.path) &&
      c.checks.length > 0,
  );
  const main = await branch();
  const verify = async () => {
    const workflow = object(await get(`/actions/workflows/${c.workflow}`));
    ok(workflow.id === c.workflow && workflow.path === c.path && workflow.state === "active");
    const page = object(await get(`/commits/${c.sha}/check-runs?per_page=100&filter=latest`));
    const checks = page.check_runs;
    ok(Array.isArray(checks) && checks.length === page.total_count);
    for (const required of c.checks) {
      ok(positiveId(required.app) && typeof required.name === "string" && required.name);
      const list = checks.filter(
        (x) => x.name === required.name && x.app?.id === required.app && x.head_sha === c.sha,
      );
      ok(list.length === 1 && list[0].status === "completed" && list[0].conclusion === "success");
    }
    ok((await branch()) === main && (await tip(main)) === c.sha);
  };
  await verify();
  if (!c.enabled) return "eligible";
  const claim = await post("/git/refs", {
    ref: `refs/heads/hexybot/release-${c.workflow}-${c.sha}`,
    sha: c.sha,
  });
  await claim.body?.cancel();
  ok(claim.status === 201);
  await verify();
  const response = await post(`/actions/workflows/${c.workflow}/dispatches`, {
    ref: main,
    inputs: { sha: c.sha },
  });
  await response.body?.cancel();
  ok(response.status === 204 || response.status === 200);
  return "dispatched";
}

export async function releaseEvidence(
  input: unknown,
  token: string,
  request: typeof fetch = fetch,
) {
  const { repo, id, sha, workflow, path, run, health } = object(input);
  ok(
    typeof repo === "string" &&
      positiveId(id) &&
      typeof sha === "string" &&
      positiveId(workflow) &&
      positiveId(run) &&
      typeof path === "string" &&
      /^\.github\/workflows\/[\w-]+\.ya?ml$/.test(path),
  );
  const { get, branch, tip } = api({
    repo,
    id,
    sha,
    token,
    request,
    enabled: false,
    checks: [],
    write: async () => {
      throw Error();
    },
  });
  const name = await branch();
  ok((await tip(`hexybot/release-${workflow}-${sha}`)) === sha);
  const observed = object(await get(`/actions/runs/${run}`));
  ok(
    observed.id === run &&
      object(observed.repository).id === id &&
      observed.workflow_id === workflow &&
      observed.path === path &&
      observed.event === "workflow_dispatch" &&
      observed.run_attempt === 1 &&
      observed.head_branch === name &&
      observed.head_sha === sha,
  );
  if (observed.status !== "completed") return "pending";
  if (observed.conclusion !== "success") return "unsuccessful";
  if (health !== undefined) {
    const { job, step } = object(health);
    ok(typeof job === "string" && job.trim() && typeof step === "string" && step.trim());
    const page = object(await get(`/actions/runs/${run}/attempts/1/jobs?per_page=100`));
    const jobs = page.jobs;
    ok(Array.isArray(jobs) && jobs.length === page.total_count);
    const matching = jobs.map(object).filter((item) => item.name === job);
    const target = matching[0];
    ok(
      matching.length === 1 &&
        target &&
        target.run_id === run &&
        target.run_attempt === 1 &&
        target.head_sha === sha &&
        target.status === "completed" &&
        target.conclusion === "success" &&
        Array.isArray(target.steps),
    );
    const probes = target.steps.map(object).filter((item) => item.name === step);
    ok(
      probes.length === 1 &&
        probes[0]?.status === "completed" &&
        probes[0].conclusion === "success",
    );
  }
  return "success";
}
