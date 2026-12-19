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
  advisory?: number[];
  owners: number[];
  reviewers: number[];
  approvals: number;
  checks: { app: number; name: string }[];
};
export function nextStep(pr: Pull, rules: Rules) {
  const { owners, reviewers, approvals, checks } = rules;
  ok(
    [owners, reviewers].every(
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
  const statuses = checks.map((required) => {
    const matches = pr.checks.filter(
      (c) => c.head_sha === pr.sha && c.name === required.name && object(c.app).id === required.app,
    );
    const check = matches.length === 1 ? matches[0] : undefined;
    return check?.status === "completed" ? check.conclusion : "pending";
  });
  if (
    statuses.some((state) =>
      ["failure", "timed_out", "action_required", "startup_failure"].includes(String(state)),
    )
  )
    return "fix-ci";
  if (statuses.some((state) => state !== "success")) return "wait-ci";
  const external = new Set<number>();
  const people = new Set<number>();
  const blocked = new Set<number>();
  let feedback = false;
  for (const r of pr.reviews) {
    if (r.commit_id !== pr.sha) continue;
    const u = object(r.user);
    if (!positiveId(u.id) || u.id === pr.author) continue;
    const bot = u.type === "Bot" && reviewers.includes(u.id);
    if (!bot && !(u.type === "User" && owners.includes(u.id))) continue;
    const votes = bot ? external : people;
    if (r.state === "COMMENTED") {
      feedback = true;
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
        ((u.type === "Bot" && reviewers.includes(u.id)) ||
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
    const reports = reviews.filter(current);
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
    ok(!page.next);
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
  return {
    sha,
    ...(coverage ? { coverage } : {}),
    step: nextStep(
      {
        sha,
        author,
        draft: current.draft,
        state: current.state,
        conflict: typeof current.mergeable === "boolean" ? !current.mergeable : null,
        ...feedback,
        checks: checks.map(object),
      },
      rules,
    ),
  } as const;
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
