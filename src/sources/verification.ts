import { matchesGlob } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { json, secret, send } from "../connectors/http.ts";
import { digest } from "../core.ts";
import { object, requireValue as ok, positiveId } from "../github/rest.ts";
import type { github, Repository } from "./github.ts";

export type Suite = {
  workflow: number;
  paths: string[];
  jobs: string[];
  evidence?: boolean;
  capture?: boolean;
  capturePaths?: string[];
  captureInput?: string;
  deferSkippedDraftRun?: boolean;
  dispatch?: { inputs: Record<string, string> };
};
export function suiteExecution({
  evidence: _evidence,
  capture: _capture,
  capturePaths: _capturePaths,
  captureInput: _captureInput,
  deferSkippedDraftRun: _defer,
  ...execution
}: Suite) {
  return execution;
}

export function validateSuites(suites: Suite[]) {
  ok(Array.isArray(suites) && suites.length > 0 && suites.length <= 20);
  ok(new Set(suites.map((s) => s.workflow)).size === suites.length);
  for (const s of suites) {
    ok(
      positiveId(s.workflow) &&
        (s.deferSkippedDraftRun === undefined ||
          (typeof s.deferSkippedDraftRun === "boolean" && !s.dispatch)) &&
        (s.evidence === undefined || typeof s.evidence === "boolean") &&
        (s.capture === undefined ||
          s.capture === false ||
          (s.capture === true && s.evidence === true && !!s.dispatch)) &&
        (s.capturePaths === undefined ||
          (s.capture === undefined &&
            s.evidence === true &&
            !!s.dispatch &&
            Array.isArray(s.capturePaths) &&
            s.capturePaths.length &&
            s.capturePaths.every((x) => typeof x === "string" && x.trim()))) &&
        (s.captureInput === undefined ||
          (s.capturePaths &&
            s.dispatch &&
            typeof s.captureInput === "string" &&
            /^[a-zA-Z_][a-zA-Z0-9_-]{0,63}$/.test(s.captureInput) &&
            s.captureInput.toLowerCase() !== "candidate_sha" &&
            Object.keys(s.dispatch.inputs).every(
              (k) => k.toLowerCase() !== s.captureInput?.toLowerCase(),
            ))) &&
        Array.isArray(s.jobs) &&
        s.jobs.length &&
        s.jobs.every((x) => typeof x === "string" && x.trim()) &&
        Array.isArray(s.paths) &&
        s.paths.length &&
        s.paths.every((x) => typeof x === "string" && x.trim()),
    );
  }
}
export function choose(suites: Suite[], files: Record<string, unknown>[]) {
  ok(files.length > 0);
  validateSuites(suites);
  const matches = (patterns: string[]) =>
    files.some((file) =>
      [file.filename, file.previous_filename].some(
        (path) =>
          typeof path === "string" && patterns.some((pattern) => matchesGlob(path, pattern)),
      ),
    );
  return suites.flatMap((s) => {
    if (s.capturePaths && matches(s.capturePaths)) {
      const dispatch = s.captureInput
        ? { inputs: { ...s.dispatch?.inputs, [s.captureInput]: "true" } }
        : s.dispatch;
      return [{ ...s, dispatch, capture: true }];
    }
    return matches(s.paths) ? [s] : [];
  });
}
type Context = {
  db: DatabaseSync;
  repo: Repository;
  api: ReturnType<typeof github>;
  pr: number;
  tree: string;
  env: NodeJS.ProcessEnv;
  request: typeof fetch;
  authorize: () => Promise<void>;
  requireCaptures?: boolean;
  verifiedAdvance?: {
    requireCurrentGate?: boolean;
    head: string;
    previous: string[];
    next: string;
    path: string;
  };
  onEvidence?: (urls: string[]) => void;
  onSkippedDraft?: (sha: string, base: unknown, attempt: string) => void;
  // Read-only reconciliation after the squash parent and tree were confirmed.
  merged?: { sha: string; base: string; commit: string };
};
// Only link an opt-in bundle from the reviewed dispatch workflow. Never fetch
// its contents or publish names, redirect URLs or arbitrary workflow output.
async function captureLink({ api, repo }: Context, run: Record<string, unknown>, sha: string) {
  try {
    const page = object(await api.get(`/actions/runs/${run.id}/artifacts?per_page=100`));
    if (!Array.isArray(page.artifacts) || page.total_count !== page.artifacts.length) return;
    const matches = page.artifacts
      .map(object)
      .filter((a) => a.name === `hexybot-evidence-${sha}-${run.run_attempt}`);
    const a = matches[0];
    if (matches.length !== 1 || !a || a.expired !== false || !positiveId(a.id)) return;
    const origin = object(a.workflow_run);
    if (
      origin.id === run.id &&
      origin.repository_id === repo.repoId &&
      origin.head_sha === run.head_sha
    )
      return `https://github.com/${repo.repo}/actions/runs/${run.id}/artifacts/${a.id}`;
  } catch {
    // Optional evidence must never decide the job verdict.
  }
}
function unchangedWorkflow(path: unknown, changed: string) {
  if (typeof path !== "string") return false;
  const file = /^(\.github\/workflows\/[\w.-]+\.ya?ml)(?:@[\w.-]+(?:\/[\w.-]+)*)?$/.exec(path)?.[1];
  return !!file && file !== changed;
}

export async function verifyPull(suites: Suite[], ctx: Context) {
  const { db, repo, api, pr, tree, env, request, authorize } = ctx;
  ok(positiveId(pr) && /^[a-f0-9]{40}$/.test(tree));
  const path = `/pulls/${pr}`;
  const initial = object(await api.get(path));
  if (!ctx.merged && initial.state === "closed")
    return initial.merged === true ? "merged" : "closed";
  async function current(input?: Record<string, unknown>) {
    const pull = input ?? object(await api.get(path));
    const head = object(pull.head);
    if (ctx.merged)
      ok(
        pull.state === "closed" &&
          pull.merged === true &&
          pull.merge_commit_sha === ctx.merged.commit &&
          head.sha === ctx.merged.sha,
      );
    else ok(pull.state === "open");
    ok(
      object(head.repo).id === repo.repoId &&
        typeof head.sha === "string" &&
        /^[a-f0-9]{40}$/.test(head.sha),
    );
    const commit = object(await api.get(`/git/commits/${head.sha}`));
    ok(object(commit.tree).sha === tree);
    let base = ctx.merged?.base ?? object(pull.base).sha;
    if (ctx.verifiedAdvance) {
      const { head: expected, previous, next } = ctx.verifiedAdvance;
      ok(head.sha === expected && (previous.some((value) => value === base) || base === next));
      base = next;
    }
    return {
      sha: head.sha,
      base,
      count: pull.changed_files,
    };
  }
  const snapshot = await current(initial);
  const files = await api.get(`${path}/files?per_page=100`);
  ok(Array.isArray(files) && files.length === snapshot.count);
  const selected = choose(suites, files.map(object));
  if (!selected.length) return "unmapped";
  db.exec("CREATE TABLE IF NOT EXISTS suite_runs (key TEXT PRIMARY KEY, run INTEGER, base TEXT)");
  const states = [];
  const evidence: string[] = [];
  let skippedDraft = false;
  for (const suite of selected) {
    const prefix = `/actions/workflows/${suite.workflow}`;
    let run: Record<string, unknown>;
    if (suite.dispatch) {
      const key = digest([repo.repoId, pr, snapshot, suiteExecution(suite)]);
      const row = db.prepare("SELECT * FROM suite_runs WHERE key=?").get(key);
      if (!row) {
        if (ctx.merged) return "dispatch-uncertain";
        const { branch, head } = await api.identity();
        if (ctx.verifiedAdvance) ok(head === ctx.verifiedAdvance.next);
        const token = secret(env, "HEXYBOT_ACTIONS_WRITE");
        await authorize();
        ok(digest(await current()) === digest(snapshot));
        if (
          db.prepare("INSERT OR IGNORE INTO suite_runs(key,base) VALUES(?,?)").run(key, head)
            .changes
        ) {
          const response = await send(
            request,
            `https://api.github.com/repos/${repo.repo}${prefix}/dispatches`,
            {
              method: "POST",
              headers: {
                authorization: `Bearer ${token}`,
                "content-type": "application/json",
                "X-GitHub-Api-Version": "2026-03-10",
              },
              body: JSON.stringify({
                ref: branch,
                inputs: { ...suite.dispatch.inputs, candidate_sha: snapshot.sha },
              }),
            },
          );
          if (response.status === 204) {
            await response.body?.cancel();
            return "dispatch-uncertain";
          }
          const result = object(await json(response));
          ok(positiveId(result.workflow_run_id));
          db.prepare("UPDATE suite_runs SET run=? WHERE key=?").run(result.workflow_run_id, key);
        }
        states.push("waiting");
        continue;
      }
      if (!positiveId(row.run)) return "dispatch-uncertain";
      run = object(await api.get(`/actions/runs/${row.run}`));
      ok(run.id === row.run && run.event === "workflow_dispatch");
      if (
        run.head_sha !== row.base ||
        (ctx.verifiedAdvance && row.base !== ctx.verifiedAdvance.next)
      )
        return "dispatch-ref-changed";
    } else {
      const runs = object(
        await api.get(`${prefix}/runs?event=pull_request&head_sha=${snapshot.sha}&per_page=100`),
      ).workflow_runs;
      ok(Array.isArray(runs));
      const latest = runs
        .map(object)
        .filter(
          (r) =>
            r.event === "pull_request" &&
            r.head_sha === snapshot.sha &&
            Array.isArray(r.pull_requests) &&
            r.pull_requests.some(
              (p) =>
                p.number === pr &&
                (p.base?.sha === snapshot.base ||
                  (ctx.verifiedAdvance &&
                    (!ctx.verifiedAdvance.requireCurrentGate ||
                      (initial.draft === true &&
                        suite.deferSkippedDraftRun === true &&
                        r.conclusion === "skipped")) &&
                    ctx.verifiedAdvance.previous.some((value) => value === p.base?.sha) &&
                    unchangedWorkflow(r.path, ctx.verifiedAdvance.path))),
            ),
        )
        .sort((a, b) => Number(b.run_number) - Number(a.run_number))[0];
      if (!latest) {
        states.push("waiting");
        continue;
      }
      run = latest;
    }
    ok(
      positiveId(run.id) &&
        run.workflow_id === suite.workflow &&
        object(run.repository).id === repo.repoId,
    );
    if (run.status !== "completed") {
      states.push("waiting");
      continue;
    }
    const succeeded = run.conclusion === "success";
    const deferred =
      initial.draft === true &&
      !suite.dispatch &&
      suite.deferSkippedDraftRun === true &&
      run.conclusion === "skipped";
    const jobs =
      succeeded || deferred
        ? object(await api.get(`/actions/runs/${run.id}/jobs?filter=latest&per_page=100`)).jobs
        : [];
    const capture =
      suite.capture && succeeded ? await captureLink(ctx, run, snapshot.sha) : undefined;
    if (suite.evidence) {
      const currentRun = object(await api.get(`/actions/runs/${run.id}`));
      if (
        !positiveId(run.run_attempt) ||
        currentRun.id !== run.id ||
        currentRun.workflow_id !== run.workflow_id ||
        currentRun.head_sha !== run.head_sha ||
        currentRun.run_attempt !== run.run_attempt ||
        currentRun.status !== run.status ||
        currentRun.conclusion !== run.conclusion
      ) {
        states.push("waiting");
        continue;
      }
      evidence.push(
        `https://github.com/${repo.repo}/actions/runs/${run.id}/attempts/${run.run_attempt}`,
      );
    }
    ok(Array.isArray(jobs));
    if (
      initial.draft === true &&
      !suite.dispatch &&
      suite.jobs.every((name) => {
        const matches = jobs.filter((j) => j.name === name);
        return (
          matches.length === 1 &&
          matches[0].run_id === run.id &&
          matches[0].head_sha === snapshot.sha &&
          matches[0].conclusion === "skipped" &&
          (!suite.evidence || matches[0].run_attempt === run.run_attempt)
        );
      })
    ) {
      // A skipped draft job is never a passing workflow. Report it separately
      // only for a single, explicitly deferred, fully attributed PR suite.
      skippedDraft =
        !ctx.merged &&
        suites.length === 1 &&
        suite.deferSkippedDraftRun === true &&
        suite.evidence === true;
      states.push("waiting");
      continue;
    }
    if (!succeeded) {
      states.push("failed");
      continue;
    }
    const passed = suite.jobs.every((name) => {
      const matches = jobs.filter((j) => j.name === name);
      return (
        matches.length === 1 &&
        matches[0].conclusion === "success" &&
        matches[0].run_id === run.id &&
        matches[0].head_sha === run.head_sha &&
        (!suite.evidence || matches[0].run_attempt === run.run_attempt) &&
        (!suite.dispatch ||
          (positiveId(run.run_attempt) &&
            matches[0].run_attempt === run.run_attempt &&
            Array.isArray(matches[0].steps) &&
            matches[0].steps.some(
              (step: unknown) =>
                object(step).name ===
                  `HexyBot verified ${snapshot.sha} attempt ${run.run_attempt}` &&
                object(step).conclusion === "success",
            )))
      );
    });
    if (passed && capture) evidence.push(capture);
    if (passed && suite.capture && !capture && (suite.capturePaths || ctx.requireCaptures))
      states.push("capture-required");
    else states.push(passed ? "passed" : "failed");
  }
  ok(digest(await current()) === digest(snapshot));
  if (skippedDraft && evidence[0]) ctx.onSkippedDraft?.(snapshot.sha, snapshot.base, evidence[0]);
  ctx.onEvidence?.(evidence);
  return states.includes("failed")
    ? "failed"
    : states.includes("capture-required")
      ? "capture-required"
      : states.includes("waiting")
        ? "waiting"
        : "passed";
}

export async function verifiedSuites(suites: Suite[], ctx: Omit<Context, "onEvidence">) {
  let links: string[] = [];
  const result = await verifyPull(suites, {
    ...ctx,
    requireCaptures: true,
    onEvidence: (urls) => {
      links = urls;
    },
  });
  if (
    result === "passed" &&
    links.filter((link) => link.includes("/attempts/")).length === suites.length
  )
    return links;
}
