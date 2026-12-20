import { object, requireValue as ok, positiveId, Rest } from "../src/github/rest.ts";
import { estimateMinutes } from "./minutes.ts";

export function usage(jobs: unknown[]) {
  const durations = new Map<number, number>();
  for (const value of jobs) {
    const job = object(value);
    if (job.conclusion === "skipped") continue;
    ok(
      positiveId(job.id) &&
        typeof job.started_at === "string" &&
        typeof job.completed_at === "string",
    );
    durations.set(job.id, (Date.parse(job.completed_at) - Date.parse(job.started_at)) / 1000);
  }
  const seconds = [...durations.values()];
  return {
    jobs: seconds.length,
    seconds: seconds.reduce((a, b) => a + b, 0),
    minutes: seconds.length ? estimateMinutes(seconds) : 0,
  };
}

// Count only runs explicitly associated with this PR by GitHub.
if (import.meta.main) {
  const [, , repo, number] = process.argv;
  const token = process.env.GH_TOKEN;
  ok(
    repo &&
      /^[\w-]+\/[\w.-]+$/.test(repo) &&
      !repo.includes("..") &&
      positiveId(Number(number)) &&
      token,
  );
  const api = new Rest(token, fetch);
  const root = `/repos/${repo}`;
  async function pages(path: string, key: string) {
    const rows = [];
    for (let n = 1; n <= 10; n++) {
      const page = await api.json(`${root + path}&per_page=100&page=${n}`);
      const values = object(page.data)[key];
      ok(Array.isArray(values));
      rows.push(...values.map(object));
      if (!page.next) return rows;
    }
    throw Error("Report exceeds pagination limit");
  }
  const pr = object((await api.json(`${root}/pulls/${Number(number)}`)).data);
  const head = object(pr.head);
  ok(typeof head.ref === "string" && typeof pr.created_at === "string");
  const runs = (
    await pages(
      "/actions/runs?branch=" +
        encodeURIComponent(head.ref) +
        "&created=" +
        encodeURIComponent(`>=${pr.created_at}`),
      "workflow_runs",
    )
  ).filter(
    (r) =>
      Array.isArray(r.pull_requests) && r.pull_requests.some((p) => object(p).number === pr.number),
  );
  const jobs = [];
  let retries = 0,
    reviews = 0;
  for (const run of runs) {
    ok(positiveId(run.id) && positiveId(run.run_attempt) && run.status === "completed");
    if (run.conclusion === "skipped") continue;
    retries += run.run_attempt - 1;
    if (run.name === "HexyBot review") reviews += run.run_attempt;
    jobs.push(...(await pages(`/actions/runs/${run.id}/jobs?filter=all`, "jobs")));
  }
  console.log(
    JSON.stringify({
      repo,
      pr: pr.number,
      runs: runs.length,
      retries,
      reviews,
      ...usage(jobs),
      elapsedSeconds: Math.floor(
        ((typeof pr.closed_at === "string" ? Date.parse(pr.closed_at) : Date.now()) -
          Date.parse(pr.created_at)) /
          1000,
      ),
    }),
  );
}
