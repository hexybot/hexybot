import { object, requireValue as ok, positiveId, Rest } from "./github/rest.ts";

type Signal = Record<string, unknown>;
type Pull = {
  sha: string;
  author: number;
  state: string;
  draft: boolean;
  conflict: boolean | null;
  reviews: Signal[];
  comments: Signal[];
  checks: Signal[];
};
type Rules = {
  deferredWorkflow?: number;
  advisory?: number[];
  // Current change requests count, but these bots don't owe an approval.
  optionalReviewers?: number[];
  draftReview?: boolean;
  owners: number[];
  reviewers: number[];
  approvals: number;
  checks: { app: number; name: string }[];
};
// GitHub can return both runs under filter=latest. Only disambiguate a
// failure for repair. Never infer passing CI from ambiguous checks.
export async function skippedBeforeFailure(
  checks: Signal[],
  gate: { app: number; name: string },
  target: { sha: string; repoId: number; branch: string; pr: number; workflow: number },
  load: () => Promise<unknown>,
) {
  const { sha, repoId, branch, pr, workflow } = target;
  if (gate.app !== 15368 || !positiveId(workflow)) return;
  const pair = checks.filter(
    (c) => c.name === gate.name && c.head_sha === sha && object(c.app).id === gate.app,
  );
  if (pair.length !== 2 || pair.some((c) => c.status !== "completed")) return;
  const skipped = pair.find((c) => c.conclusion === "skipped"),
    failed = pair.find((c) => c.conclusion === "failure");
  if (!skipped || !failed) return;
  const old = object(skipped.check_suite).id,
    current = object(failed.check_suite).id;
  if (!positiveId(old) || !positiveId(current) || old === current) return;
  const page = object(await load());
  if (
    page.total_count !== 2 ||
    !Array.isArray(page.workflow_runs) ||
    page.workflow_runs.length !== 2
  )
    return;
  const runs = page.workflow_runs.map(object);
  if (
    !runs.every(
      (r) =>
        positiveId(r.id) &&
        positiveId(r.run_number) &&
        r.workflow_id === workflow &&
        r.event === "pull_request" &&
        r.status === "completed" &&
        r.head_sha === sha &&
        r.head_branch === branch &&
        object(r.repository).id === repoId &&
        object(r.head_repository).id === repoId &&
        Array.isArray(r.pull_requests) &&
        r.pull_requests.length === 1 &&
        object(r.pull_requests[0]).number === pr,
    )
  )
    return;
  const before = runs.find((r) => r.check_suite_id === old && r.conclusion === "skipped");
  const after = runs.find((r) => r.check_suite_id === current && r.conclusion === "failure");
  if (
    before &&
    after &&
    before.id !== after.id &&
    Number(before.run_number) < Number(after.run_number)
  )
    return skipped;
}

function matchChecks(pr: Pick<Pull, "sha" | "checks">, requiredChecks: Rules["checks"]) {
  return requiredChecks.map(({ name, app }) => {
    const named = pr.checks.filter((check) => check.name === name);
    const current = named.filter((check) => check.head_sha === pr.sha);
    const matches = current.filter((check) => object(check.app).id === app);
    const run = matches.length === 1 ? matches[0] : undefined;
    return {
      name,
      app,
      run,
      state: run?.status === "completed" ? run.conclusion : "pending",
      missing:
        matches.length > 1
          ? "Multiple runs match"
          : current.length
            ? "A different app reported a result"
            : named.length
              ? "A result refers to a different revision"
              : "No result reported yet",
    };
  });
}

const failingChecks = ["failure", "timed_out", "action_required", "startup_failure"];

export function nextStep(pr: Pull, rules: Rules) {
  const { owners, reviewers, approvals, checks } = rules;
  ok(
    [owners, reviewers, rules.optionalReviewers ?? []].every(
      (ids) => Array.isArray(ids) && ids.length <= 100 && ids.every(positiveId),
    ),
  );
  ok(Number.isInteger(approvals) && approvals >= 0 && approvals <= new Set(owners).size);
  ok(
    Array.isArray(checks) &&
      checks.length &&
      checks.length <= 20 &&
      checks.every((c) => positiveId(c.app) && typeof c.name === "string" && c.name.trim()),
  );
  ok(/^[0-9a-f]{40}$/.test(pr.sha) && positiveId(pr.author));
  if (pr.state !== "open") return "closed";
  if (pr.conflict) return "resolve-conflict";
  const matches = matchChecks(pr, checks);
  if (matches.some(({ state }) => failingChecks.includes(String(state)))) return "fix-ci";
  if (matches.some(({ state }) => state !== "success")) return "wait-ci";
  return reviewStep(pr, rules);
}

function reviewStep(pr: Pull, { owners, reviewers, optionalReviewers = [], approvals }: Rules) {
  const external = new Set<number>();
  const people = new Set<number>();
  const blocked = new Set<number>();
  let feedback = false;
  for (const r of pr.reviews) {
    if (r.commit_id !== pr.sha || r.state === "PENDING") continue;
    const u = object(r.user);
    if (!positiveId(u.id) || u.id === pr.author) continue;
    const bot = u.type === "Bot" && (reviewers.includes(u.id) || optionalReviewers.includes(u.id));
    if (!bot && !(u.type === "User" && owners.includes(u.id))) continue;
    const votes = bot ? external : people;
    if (r.state === "COMMENTED") {
      if (!bot || reviewers.includes(u.id)) feedback = true;
      continue;
    }
    votes.delete(u.id);
    blocked.delete(u.id);
    if (r.state === "CHANGES_REQUESTED") blocked.add(u.id);
    if (r.state === "APPROVED") votes.add(u.id);
  }
  if (blocked.size) return "changes-requested";
  if (
    feedback ||
    pr.comments.some((c) => {
      if (c.commit_id !== pr.sha || !c.user) return false;
      const u = object(c.user);
      return (
        positiveId(u.id) &&
        u.id !== pr.author &&
        ((u.type === "Bot" && (reviewers.includes(u.id) || optionalReviewers.includes(u.id))) ||
          (u.type === "User" && owners.includes(u.id)))
      );
    })
  )
    return "inspect-feedback";
  if (reviewers.some((id) => !external.has(id))) return "wait-review";
  if (people.size < approvals) return "wait-owners";
  if (pr.conflict === null) return "wait-mergeability";
  return pr.draft ? "draft-ready" : "ready-for-human";
}

type Scope = { repoId: number; branch: string; sha: string; author?: number; tracked?: number[] };

export function isTracked(pr: Signal, scope: Scope) {
  const { repoId, branch, sha, author, tracked = [] } = scope;
  const head = object(pr.head),
    base = object(pr.base),
    user = object(pr.user);
  ok(
    positiveId(repoId) &&
      branch &&
      typeof sha === "string" &&
      /^[a-f0-9]{40}$/.test(sha) &&
      Array.isArray(tracked) &&
      tracked.length <= 100 &&
      tracked.every(positiveId),
  );
  if (
    pr.state !== "open" ||
    !positiveId(pr.number) ||
    head.sha !== sha ||
    object(head.repo).id !== repoId ||
    object(base.repo).id !== repoId ||
    base.ref !== branch
  )
    return false;
  return (
    tracked.includes(pr.number) ||
    (positiveId(author) &&
      user.type === "Bot" &&
      user.id === author &&
      typeof head.ref === "string" &&
      /^hexybot\/draft-[a-f0-9]{32}$/.test(head.ref))
  );
}

function noteLabel(body: unknown) {
  const text = typeof body === "string" ? body.slice(0, 1024) : "";
  if (/review limit reached|used all free OSS reviews/i.test(text)) return "Quota notice";
  if (/review (skipped|failed)/i.test(text)) return "Skipped or failed";
  if (/linked issues|requirement gaps/i.test(text) && !/code review by/i.test(text))
    return "Requirements";
  if (/code review by/i.test(text)) return "Review report";
  if (/reviewer's guide|PR summary by/i.test(text)) return "Guide";
  return "Comment";
}

async function reviewerCoverage(
  ids: number[],
  repo: string,
  number: number,
  sha: string,
  reviews: Signal[],
  comments: Signal[],
  api: Rest,
) {
  ok(
    Array.isArray(ids) &&
      ids.length <= 20 &&
      ids.every(positiveId) &&
      new Set(ids).size === ids.length,
  );
  if (!ids.length) return undefined;
  let notes: Signal[] = [];
  let incomplete = false;
  try {
    const page = await api.json(`/repos/${repo}/issues/${number}/comments?per_page=100`);
    ok(Array.isArray(page.data));
    notes = page.data.map(object);
    incomplete = page.next;
  } catch {
    incomplete = true;
  }
  const lines = [
    "#### Advisory reviewers",
    "",
    "Counts cover this revision. Conversation links may refer to older changes. Labels are hints only.",
    "",
  ];
  for (const id of ids) {
    const matches = (row: Signal) => {
      const user = row.user as Signal | null;
      return user?.type === "Bot" && user.id === id;
    };
    const current = (row: Signal) => matches(row) && row.commit_id === sha;
    const links = notes.filter(matches).map((note) => {
      if (!positiveId(note.id)) {
        incomplete = true;
        return "Missing link";
      }
      return `[${noteLabel(note.body)}](https://github.com/${repo}/pull/${number}#issuecomment-${note.id})`;
    });
    const reports = reviews.filter((row) => current(row) && row.state !== "PENDING");
    for (const report of reports) {
      if (positiveId(report.id) && typeof report.body === "string" && report.body.trim())
        links.push(
          `[Review body](https://github.com/${repo}/pull/${number}#pullrequestreview-${report.id})`,
        );
    }
    lines.push(
      `- Bot ${id} · ${reports.length} review submissions · ${comments.filter(current).length} inline comments` +
        (links.length ? " · " + links.join(" · ") : ""),
    );
  }
  if (incomplete) lines.push("", "Conversation coverage incomplete. Inspect the PR directly.");
  return lines.join("\n");
}

export class IncompleteFollowEvidence extends Error {}

export async function follow(
  repo: string,
  number: number,
  token: string,
  rules: Rules,
  request: typeof fetch = fetch,
  scope?: Scope,
) {
  ok(/^[-\w]+\/[-\w.]+$/.test(repo) && positiveId(number));
  const api = new Rest(token, request);
  const get = async (path: string) => {
    const page = await api.json(`/repos/${repo}/${path}`);
    if (page.next)
      throw new IncompleteFollowEvidence("Inspect all pages of PR evidence in GitHub.");
    return page.data;
  };
  const path = `pulls/${number}`;
  const pull = object(await get(path));
  const sha = object(pull.head).sha;
  const author = object(pull.user).id;
  ok(
    typeof sha === "string" &&
      /^[0-9a-f]{40}$/.test(sha) &&
      positiveId(author) &&
      pull.number === number,
  );
  if (scope) ok(isTracked(pull, scope));
  const reviews = await get(`${path}/reviews?per_page=100`);
  const comments = await get(`${path}/comments?per_page=100`);
  const page = object(await get(`commits/${sha}/check-runs?per_page=100&filter=latest`));
  const checks = page.check_runs;
  if (
    Array.isArray(checks) &&
    typeof page.total_count === "number" &&
    page.total_count > checks.length
  )
    throw new IncompleteFollowEvidence("Inspect all check runs in GitHub.");
  ok(
    Array.isArray(reviews) &&
      Array.isArray(comments) &&
      Array.isArray(checks) &&
      page.total_count === checks.length,
  );
  let feedback = { reviews: reviews.map(object), comments: comments.map(object) };
  const base = object(pull.base).sha;
  if (
    typeof base === "string" &&
    feedback.comments.some((c) => c.commit_id === sha && typeof c.node_id === "string")
  ) {
    const [owner, name] = repo.split("/");
    try {
      const response = object(
        (
          await api.json("/graphql", {
            query: `query($owner:String!,$name:String!,$number:Int!){
        repository(owner:$owner,name:$name){pullRequest(number:$number){
          headRefOid baseRefOid reviewThreads(first:100){
            pageInfo{hasNextPage} nodes{isResolved comments(first:100){pageInfo{hasNextPage} nodes{id}}}
          }
        }}
      }`,
            variables: { owner, name, number },
          })
        ).data,
      );
      ok(!response.errors);
      feedback = openFeedback(
        feedback.reviews,
        feedback.comments,
        object(object(response.data).repository).pullRequest,
        sha,
        base,
      );
    } catch {
      // Preserve every REST reminder when thread state cannot be proved.
    }
  }
  const coverage =
    rules.advisory === undefined
      ? undefined
      : await reviewerCoverage(
          rules.advisory,
          repo,
          number,
          sha,
          reviews.map(object),
          comments.map(object),
          api,
        );
  const current = object(await get(path));
  ok(
    object(current.head).sha === sha &&
      object(current.base).sha === object(pull.base).sha &&
      typeof current.draft === "boolean" &&
      typeof current.state === "string",
  );
  if (scope) ok(current.number === number && isTracked(current, scope));
  const snapshot = {
    sha,
    author,
    draft: current.draft,
    state: current.state,
    conflict: typeof current.mergeable === "boolean" ? !current.mergeable : null,
    ...feedback,
    checks: checks.map(object),
  };
  const gate = rules.checks[0];
  const topic = object(current.head).ref;
  if (
    scope &&
    gate &&
    rules.checks.length === 1 &&
    rules.deferredWorkflow &&
    typeof topic === "string" &&
    snapshot.state === "open" &&
    !snapshot.conflict
  ) {
    const workflow = rules.deferredWorkflow;
    const skipped = await skippedBeforeFailure(
      snapshot.checks,
      gate,
      { sha, repoId: scope.repoId, branch: topic, pr: number, workflow },
      () =>
        get(`actions/workflows/${workflow}/runs?event=pull_request&head_sha=${sha}&per_page=100`),
    );
    if (skipped) snapshot.checks = snapshot.checks.filter((check) => check !== skipped);
  }
  const step = nextStep(snapshot, rules);
  // A ready-only gate can leave an otherwise reviewable draft waiting forever.
  // Expose the review state separately. Never turn skipped CI into success.
  const draftReview =
    rules.draftReview &&
    snapshot.draft &&
    step === "wait-ci" &&
    matchChecks(snapshot, rules.checks).every(
      ({ state }) => state === "skipped" || state === "success",
    )
      ? reviewStep(snapshot, rules)
      : undefined;
  const failedSuites =
    step === "fix-ci"
      ? matchChecks(snapshot, rules.checks)
          .filter((x) => x.app === 15368 && x.state === "failure")
          .map((x) => (x.run?.check_suite as Signal | undefined)?.id)
          .filter(positiveId)
      : [];
  let checkSummary = "";
  if (step === "fix-ci" || step === "wait-ci" || step === "resolve-conflict") {
    try {
      checkSummary = checkBlockers(
        snapshot,
        rules.checks,
        `https://github.com/${repo}/pull/${number}/checks`,
      );
    } catch (error) {
      // A conflict takes priority even when the optional check details cannot be read.
      if (step !== "resolve-conflict") throw error;
    }
  }
  return {
    sha,
    ...(draftReview ? { draftReview } : {}),
    ...(failedSuites.length ? { failedSuites } : {}),
    ...(coverage ? { coverage } : {}),
    ...(step === "wait-ci"
      ? { missingCheck: matchChecks(snapshot, rules.checks).some((x) => !x.run) }
      : {}),
    ...(checkSummary ? { checkSummary } : {}),
    // Keep stopped jobs advisory. The fix-ci decision can authorize a repair.
    ...(step === "wait-ci" &&
    matchChecks(snapshot, rules.checks).some(
      ({ run }) => run?.status === "completed" && run.conclusion !== "success",
    )
      ? { inspectChecks: true }
      : {}),
    step,
  } as const;
}

const checkConclusions = new Map([
  ["failure", "Failed. Inspect the check output."],
  ["timed_out", "Timed out. Inspect the check output."],
  ["action_required", "Needs action. Inspect the check output."],
  ["startup_failure", "Failed to start. Inspect the check output."],
  ["skipped", "Skipped. Inspect the workflow conditions."],
  ["cancelled", "Cancelled. Decide whether to rerun the check."],
  ["stale", "Stale. Inspect the workflow for this revision."],
  ["neutral", "Completed with a neutral result. Inspect the check output."],
]);

function checkBlockers(snapshot: Pull, required: Rules["checks"], checksUrl: string) {
  const lines = matchChecks(snapshot, required).flatMap(({ name, app, run, state, missing }) => {
    if (state === "success") return [];
    const reason = !run
      ? `${missing}. Expected app ${app} on revision ${snapshot.sha.slice(0, 12)}.`
      : run.status === "in_progress"
        ? "In progress. Wait for completion."
        : run.status !== "completed"
          ? "Pending. Wait for completion."
          : (checkConclusions.get(String(state)) ??
            "Completed without success. Inspect the check output.");
    const safeName = name
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 160)
      .replace(/[^\p{L}\p{N} ]/gu, (character) => `&#${character.codePointAt(0)};`);
    const link = positiveId(run?.id)
      ? `[Open check run](${checksUrl}?check_run_id=${run.id})`
      : `[Open PR checks](${checksUrl})`;
    return [`- **${safeName}** · ${reason} ${link}`];
  });
  return lines.length ? ["#### Required checks", "", ...lines].join("\n") : "";
}

export function openFeedback(
  reviews: Signal[],
  comments: Signal[],
  raw: unknown,
  head: string,
  base: string,
) {
  const pr = object(raw),
    threads = object(pr.reviewThreads);
  ok(
    pr.headRefOid === head &&
      pr.baseRefOid === base &&
      object(threads.pageInfo).hasNextPage === false &&
      Array.isArray(threads.nodes),
  );
  const states = new Map<string, boolean>();
  for (const entry of threads.nodes) {
    const thread = object(entry),
      list = object(thread.comments);
    ok(
      typeof thread.isResolved === "boolean" &&
        object(list.pageInfo).hasNextPage === false &&
        Array.isArray(list.nodes),
    );
    for (const item of list.nodes) {
      const id = object(item).id;
      ok(typeof id === "string" && id && !states.has(id));
      states.set(id, thread.isResolved);
    }
  }
  const seen = new Set(comments.map((c) => c.node_id));
  ok(
    seen.size === comments.length &&
      states.size === seen.size &&
      [...states.keys()].every((id) => seen.has(id)),
  );
  const active = comments.filter((c) => !states.get(String(c.node_id)));
  return {
    comments: active,
    reviews: reviews.filter(
      (r) =>
        r.state !== "COMMENTED" ||
        r.body !== "" ||
        !positiveId(r.id) ||
        !comments.some((c) => c.pull_request_review_id === r.id) ||
        active.some((c) => c.pull_request_review_id === r.id),
    ),
  };
}

export function followText(step: ReturnType<typeof nextStep>) {
  const messages = {
    closed: "This PR is closed. No follow-up is needed.",
    "resolve-conflict": "Resolve the merge conflict before reviewing this revision.",
    "fix-ci": "A required check failed or needs attention. Inspect the first failing job.",
    "wait-ci": "Required checks haven’t all passed. Check their status before proceeding.",
    "changes-requested": "A reviewer requested changes. Review the blocking comments first.",
    "inspect-feedback":
      "Feedback needs a look. Review the current comments before deciding what to change.",
    "wait-review": "Waiting for the configured reviews on this revision.",
    "wait-owners": "Waiting for the required owner approvals on this revision.",
    "wait-mergeability": "GitHub hasn’t confirmed whether this revision can merge cleanly.",
    "draft-ready":
      "The configured checks and review requirements are met. An owner can decide whether to mark the draft ready.",
    "ready-for-human":
      "The configured checks and review requirements are met. A human can make the merge decision.",
  };
  return messages[step];
}

export function followActor(step: ReturnType<typeof nextStep>) {
  const actors = {
    closed: undefined,
    "resolve-conflict": "PR author",
    "fix-ci": "PR author",
    "wait-ci": "Required CI",
    "changes-requested": "PR author",
    "inspect-feedback": "PR author",
    "wait-review": "Configured reviewer",
    "wait-owners": "Independent owner",
    "wait-mergeability": "GitHub",
    "draft-ready": "Owner",
    "ready-for-human": "Maintainer",
  };
  return actors[step];
}

export function followSummary(
  number: number,
  result: Pick<
    Awaited<ReturnType<typeof follow>>,
    "step" | "sha" | "checkSummary" | "coverage" | "inspectChecks"
  >,
) {
  const actor = result.inspectChecks ? "PR author" : followActor(result.step);
  return [
    `### HexyBot · PR #${number}`,
    actor && `**Next responsible role** · ${actor}`,
    result.inspectChecks
      ? "A required check finished without passing. Inspect the result and decide whether to rerun it."
      : followText(result.step),
    result.checkSummary,
    result.coverage,
    `Advisory · revision \`${result.sha.slice(0, 12)}\``,
  ]
    .filter(Boolean)
    .join("\n\n");
}
