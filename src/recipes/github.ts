import { object, requireValue as ok, positiveId, Rest, sameName } from "../github/rest.ts";
import { type Config, catalog, workInProgress } from "./index.ts";

function identity(c: Config, value: unknown) {
  const repo = object(value);
  ok(repo.id === c.repoId && sameName(repo.full_name, c.repo));
  return repo;
}

// The gate is a check only. Absence of evidence must never clear a hold.
export async function gate(
  c: Config,
  number: number,
  head: string,
  token: string,
  request = fetch,
) {
  ok(
    token.trim() &&
      c.recipes.includes("wip") &&
      c.maxReads >= 3 &&
      positiveId(number) &&
      /^[a-f0-9]{40}(?:[a-f0-9]{24})?$/.test(head),
  );
  const api = new Rest(token, request);
  const path = `/repos/${c.repo}/pulls/${number}`;
  async function read() {
    const p = object((await api.json(path)).data);
    identity(c, object(p.base).repo);
    ok(
      p.number === number &&
        p.state === "open" &&
        object(p.head).sha === head &&
        typeof p.title === "string" &&
        typeof p.draft === "boolean" &&
        positiveId(p.commits) &&
        p.commits <= 100,
    );
    return { title: p.title, draft: p.draft, count: p.commits };
  }
  const start = await read();
  if (start.draft || workInProgress(start.title, [])) return false;
  const { data, next } = await api.json(`${path}/commits?per_page=100`);
  ok(
    !next && Array.isArray(data) && data.length === start.count && object(data.at(-1)).sha === head,
  );
  const messages = data.map((row) => {
    const message = object(object(row).commit).message;
    ok(typeof message === "string");
    return message;
  });
  const end = await read();
  ok(start.title === end.title && start.count === end.count && !end.draft);
  return !workInProgress(start.title, messages);
}

export async function readGithub(c: Config, token: string, request = fetch, now = Date.now()) {
  ok(token.trim());
  const api = new Rest(token, request);
  let reads = 0;
  const get = (path: string) => {
    ok(reads < c.maxReads);
    reads++;
    return api.json(`/repos/${c.repo}${path}`);
  };
  const repo = identity(c, (await get("")).data);
  ok(typeof repo.default_branch === "string" && repo.default_branch);
  const partial = new Set<string>();
  const result: Record<string, unknown> = { repoId: c.repoId, defaultBranch: repo.default_branch };
  const since = now - c.days * 86400000;
  const uses = new Set(c.recipes.flatMap((k) => catalog[k].uses));
  async function collect(key: string, path: string, closed = false) {
    const entries: Record<string, unknown>[] = [];
    for (let page = 1; page <= 5; page++) {
      const { data, next } = await get(`${path}per_page=100&page=${page}`);
      ok(Array.isArray(data) && data.length <= 100);
      const rows = data.map(object);
      entries.push(...rows);
      if (
        !next ||
        (closed &&
          rows.some((r) => typeof r.updated_at === "string" && Date.parse(r.updated_at) < since))
      )
        break;
      if (page === 5 || reads >= c.maxReads) {
        partial.add(key);
        break;
      }
    }
    return entries;
  }
  async function source(name: string, fn: () => Promise<unknown>) {
    if (!uses.has(name)) return;
    try {
      result[name] = await fn();
    } catch {
      partial.add(name);
    }
  }
  await source("pulls", async () => {
    const pulls = await collect("pulls", "/pulls?state=open&");
    if (c.recipes.some((k) => ["release", "weekly", "branches"].includes(k))) {
      try {
        pulls.push(
          ...(await collect("pulls", "/pulls?state=closed&sort=updated&direction=desc&", true)),
        );
      } catch {
        partial.add("pulls");
      }
    }
    const seen = new Set<number>();
    for (const p of pulls) {
      ok(
        positiveId(p.number) && !seen.has(p.number) && ["open", "closed"].includes(String(p.state)),
      );
      identity(c, object(p.base).repo);
      seen.add(p.number);
    }
    return pulls;
  });
  await source("issues", () => collect("issues", "/issues?state=open&"));
  await source("branches", () => collect("branches", "/branches?"));
  await source("jobs", async () => {
    const { data, next } = await get(
      `/actions/runs?created=%3E%3D${new Date(since).toISOString().slice(0, 10)}&per_page=100`,
    );
    const runs = object(data).workflow_runs;
    ok(Array.isArray(runs) && runs.length <= 100);
    if (next || Number(object(data).total_count) > runs.length) partial.add("jobs");
    const all: Record<string, unknown>[] = [];
    for (const raw of runs) {
      const r = object(raw);
      if (
        !["failure", "timed_out", "action_required", "startup_failure"].includes(
          String(r.conclusion),
        )
      )
        continue;
      ok(positiveId(r.id) && positiveId(r.run_attempt));
      if (reads >= c.maxReads) {
        partial.add("jobs");
        break;
      }
      const reply = await get(`/actions/runs/${r.id}/attempts/${r.run_attempt}/jobs?per_page=100`);
      const { jobs, total_count } = object(reply.data);
      ok(Array.isArray(jobs) && jobs.length <= 100);
      if (
        reply.next ||
        total_count !== jobs.length ||
        !jobs.some((job) =>
          ["failure", "timed_out", "action_required", "startup_failure"].includes(
            object(job).conclusion as string,
          ),
        )
      )
        partial.add("jobs");
      for (const job of jobs) {
        const j = object(job);
        ok(j.run_id === r.id && j.head_sha === r.head_sha);
        all.push(j);
      }
    }
    return all;
  });
  return { ...result, partial: [...partial], reads };
}
