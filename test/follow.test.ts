import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { nextStep } from "../src/follow.ts";

const sha = "a".repeat(40);
const user = { type: "User", id: 10 };
const bot = { type: "Bot", id: 20 };
const review = { user, commit_id: sha, state: "APPROVED" };
const check = {
  head_sha: sha,
  name: "CI",
  app: { id: 42 },
  status: "completed",
  conclusion: "success",
};
const normal = {
  sha,
  author: 1,
  state: "open",
  draft: false,
  conflict: false,
  reviews: [review],
  checks: [check],
  comments: [],
};
const external = { reviewers: [20], owners: [10], approvals: 1, checks: [{ name: "CI", app: 42 }] };
const approved = { ...normal, reviews: [review, { ...review, user: bot }] };
test("follow-up distinguishes reviewer, manager and approval decisions", () => {
  const cases: [string, Parameters<typeof nextStep>[0], Parameters<typeof nextStep>[1]][] = [
    ["closed", { ...normal, state: "closed" }, external],
    ["resolve-conflict", { ...approved, conflict: true }, external],
    ["fix-ci", { ...approved, checks: [{ ...check, conclusion: "failure" }] }, external],
    ["wait-ci", { ...approved, checks: [] }, external],
    ["wait-ci", { ...approved, checks: [{ ...check, app: { id: 11 } }] }, external],
    ["wait-review", normal, external],
    [
      "wait-review",
      { ...normal, reviews: [review, { ...review, user: bot, commit_id: "b".repeat(40) }] },
      external,
    ],
    ["inspect-feedback", { ...approved, comments: [{ user: bot, commit_id: sha }] }, external],
    [
      "changes-requested",
      { ...approved, reviews: [...approved.reviews, { ...review, state: "CHANGES_REQUESTED" }] },
      external,
    ],
    ["wait-owners", { ...approved, author: 10 }, external],
    [
      "wait-owners",
      { ...approved, reviews: [...approved.reviews, review] },
      { ...external, owners: [10, 11], approvals: 2 },
    ],
    ["ready-for-human", approved, external],
    ["draft-ready", { ...approved, draft: true }, external],
    ["ready-for-human", normal, { ...external, reviewers: [], approvals: 0 }],
    [
      "wait-review",
      { ...normal, reviews: [review, { ...review, user: { id: 20, type: "User" } }] },
      external,
    ],
    [
      "inspect-feedback",
      { ...normal, reviews: [review, { ...review, user: bot, state: "COMMENTED" }] },
      external,
    ],
  ];
  for (const [expected, pr, p] of cases) assert.equal(nextStep(pr, p), expected);
});

test("optional reviewers can request changes without holding a draft for votes or summaries", () => {
  const rules = { ...external, reviewers: [], optionalReviewers: [20, 21] };
  const draft = { ...normal, draft: true };
  assert.equal(nextStep(draft, rules), "draft-ready");
  assert.equal(nextStep({ ...draft, reviews: [] }, rules), "wait-owners");
  for (const id of rules.optionalReviewers) {
    const account = { ...bot, id };
    const comment = { ...review, user: account, state: "COMMENTED" };
    const block = { ...comment, state: "CHANGES_REQUESTED" };
    assert.equal(nextStep({ ...draft, reviews: [review, comment] }, rules), "draft-ready");
    assert.equal(nextStep({ ...draft, comments: [comment] }, rules), "inspect-feedback");
    assert.equal(
      nextStep({ ...draft, reviews: [review, block, comment] }, rules),
      "changes-requested",
    );
    assert.equal(
      nextStep({ ...draft, reviews: [review, block, { ...block, state: "APPROVED" }] }, rules),
      "draft-ready",
    );
    assert.equal(
      nextStep({ ...draft, reviews: [review, { ...block, commit_id: "b".repeat(40) }] }, rules),
      "draft-ready",
    );
    assert.equal(
      nextStep({ ...draft, reviews: [review, { ...block, user: { type: "User", id } }] }, rules),
      "draft-ready",
    );
    assert.equal(
      nextStep({ ...draft, reviews: [review, { ...block, user: { type: "Bot", id: 99 } }] }, rules),
      "draft-ready",
    );
  }
  assert.equal(nextStep(draft, { ...rules, reviewers: [20] }), "wait-review");
});

test("pending reviews cannot replace submitted votes or clear a change request", () => {
  const pending = { ...review, state: "PENDING" };
  const requested = { ...review, state: "CHANGES_REQUESTED" };
  assert.equal(
    nextStep(
      { ...approved, reviews: [...approved.reviews, requested, pending] },
      { ...external, approvals: 0 },
    ),
    "changes-requested",
  );
  assert.equal(
    nextStep(
      { ...approved, reviews: [...approved.reviews, pending, { ...pending, user: bot }] },
      external,
    ),
    "ready-for-human",
  );
  assert.equal(
    nextStep({ ...normal, reviews: [review, { ...pending, user: bot }] }, external),
    "wait-review",
  );
});

test("unknown mergeability and current owner feedback prevent premature readiness", () => {
  assert.equal(nextStep({ ...approved, conflict: null }, external), "wait-mergeability");
  assert.equal(
    nextStep({ ...approved, comments: [{ user, commit_id: sha }] }, external),
    "inspect-feedback",
  );
  assert.equal(
    nextStep(
      { ...approved, reviews: [...approved.reviews, { ...review, state: "COMMENTED" }] },
      external,
    ),
    "inspect-feedback",
  );
  assert.equal(
    nextStep(
      { ...approved, comments: [{ user: { type: "User", id: 999 }, commit_id: sha }] },
      external,
    ),
    "ready-for-human",
  );
});

test("delayed events resume only tracked PRs or matching same-repo managed drafts", async () => {
  const { isTracked } = await import("../src/follow.ts");
  const scope = { repoId: 7, branch: "main", sha, author: 9, tracked: [12] };
  const pr = {
    state: "open",
    number: 5,
    user: { id: 9, type: "Bot" },
    head: { sha, ref: `hexybot/draft-${"1".repeat(32)}`, repo: { id: 7 } },
    base: { ref: "main", repo: { id: 7 } },
  };
  assert.equal(isTracked(pr, scope), true);
  assert.equal(isTracked({ ...pr, user: { id: 8, type: "Bot" } }, scope), false);
  assert.equal(isTracked({ ...pr, number: 12, user: { id: 8, type: "User" } }, scope), true);
  assert.equal(
    isTracked({ ...pr, number: 12, head: { ...pr.head, repo: { id: 8 } } }, scope),
    false,
  );
  assert.equal(isTracked({ ...pr, state: "closed" }, scope), false);
  assert.equal(isTracked({ ...pr, head: { ...pr.head, sha: "b".repeat(40) } }, scope), false);
  assert.equal(isTracked({ ...pr, head: { ...pr.head, ref: "hexybot/draft-fake" } }, scope), false);
  assert.equal(isTracked({ ...pr, base: { ...pr.base, ref: "dev" } }, scope), false);
  assert.equal(isTracked(pr, { ...scope, author: undefined, tracked: [] }), false);
});

test("automatic follow-up filters reviews and CI before assigning a runner", async () => {
  const { parse } = await import("yaml");
  const { readFileSync } = await import("node:fs");
  for (const file of ["examples/follow.yml", ".github/workflows/follow.yml"]) {
    const flow = parse(readFileSync(file, "utf8"));
    assert.ok(flow.on.pull_request_review_comment.types.includes("created"));
    assert.match(flow.jobs.follow.if, /\.tracked/);
    assert.match(flow.jobs.follow.if, /\.author/);
    assert.match(flow.jobs.follow.if, /\.reviewers/);
    assert.match(flow.jobs.follow.if, /workflow_run\.pull_requests\[0\]\.head\.ref/);
    assert.equal(flow.on.schedule, undefined);
  }
});

test("separate deliveries recompute readiness without polling or writing to GitHub", async () => {
  const { follow } = await import("../src/follow.ts");
  const scope = { repoId: 7, branch: "main", sha, tracked: [5] };
  const pull = {
    number: 5,
    user: { id: 1, type: "User" },
    draft: false,
    state: "open",
    mergeable: true,
    head: { sha, repo: { id: 7 } },
    base: { sha: "c".repeat(40), ref: "main", repo: { id: 7 } },
  };
  let reviews = [review];
  let reads = 0;
  const request: typeof fetch = async (url, init) => {
    reads++;
    assert.equal(init?.method, "GET");
    const path = new URL(String(url)).pathname;
    if (path.endsWith("/reviews")) return Response.json(reviews);
    if (path.endsWith("/comments")) return Response.json([]);
    if (path.endsWith("/check-runs")) return Response.json({ total_count: 1, check_runs: [check] });
    assert.ok(path.endsWith("/pulls/5"));
    return Response.json(pull);
  };
  const run = () => follow("org/example", 5, "fake", external, request, scope);
  assert.equal((await run()).step, "wait-review");
  assert.equal(reads, 5);
  reviews = [review, { ...review, user: bot }];
  assert.equal((await run()).step, "ready-for-human");
  assert.equal(reads, 10);
  pull.head.sha = "d".repeat(40);
  await assert.rejects(run());
  assert.equal(reads, 11);
});

test("resolved inline-only comments clear feedback only with complete current thread evidence", async () => {
  const { openFeedback } = await import("../src/follow.ts");
  const reviews = [{ id: 8, state: "COMMENTED", body: "" }],
    comments = [{ node_id: "C", pull_request_review_id: 8 }];
  const thread = {
    isResolved: true,
    comments: { nodes: [{ id: "C" }], pageInfo: { hasNextPage: false } },
  };
  const run = (data: unknown) => openFeedback(reviews, comments, data, sha, "b".repeat(40));
  const pr = {
    headRefOid: sha,
    baseRefOid: "b".repeat(40),
    reviewThreads: { nodes: [thread], pageInfo: { hasNextPage: false } },
  };
  assert.deepEqual(run(pr), { reviews: [], comments: [] });
  thread.isResolved = false;
  assert.deepEqual(run(pr), { reviews, comments });
  thread.isResolved = true;
  assert.ok(reviews[0]);
  reviews[0].body = "additional concern";
  assert.deepEqual(run(pr).reviews, reviews);
  assert.throws(() => run({ ...pr, headRefOid: "d".repeat(40) }));
  pr.reviewThreads.pageInfo.hasNextPage = true;
  assert.throws(() => run(pr));
});

test("follow-up copy gives a safe next step and separates CI, feedback and human review", async () => {
  const { followText } = await import("../src/follow.ts");
  assert.match(followText("inspect-feedback"), /feedback/i);
  assert.match(followText("fix-ci"), /failed/i);
  assert.match(followText("ready-for-human"), /human/i);
  assert.match(followText("draft-ready"), /draft/i);
});

test("optional bot notes surface conversation-only reports without accepting votes or copying text", async () => {
  const { follow } = await import("../src/follow.ts");
  const pull = {
    number: 5,
    head: { sha },
    base: { sha },
    user: { id: 1 },
    state: "open",
    draft: false,
    mergeable: true,
  };
  let partial = false;
  let ownerApproved = false;
  const request: typeof fetch = async (url) => {
    const path = new URL(String(url)).pathname;
    if (path.endsWith("/issues/5/comments"))
      return Response.json(
        [
          { id: 7, user: bot, body: "## Code Review by Qodo\nBugs (2) @everyone" },
          { id: 8, user: bot, body: "> ## Review limit reached" },
          { id: 9, user: { ...bot, id: 21 }, body: "### Linked issues\n7 of 7 met" },
          { id: 10, user: { type: "User", id: 20 }, body: "approved" },
          { id: 11, user: { ...bot, id: 99 }, body: "approved" },
        ],
        { headers: partial ? { link: '<https://example.org>; rel="next"' } : {} },
      );
    if (path.endsWith("/reviews"))
      return Response.json([
        ...(ownerApproved ? [review] : []),
        { user: bot, commit_id: sha, state: "COMMENTED", id: 71, body: "private" },
        { ...review, user: bot, id: 72, body: "" },
        { ...review, user: bot, state: "PENDING", id: 73, body: "draft" },
      ]);
    if (path.endsWith("/comments"))
      return Response.json([{ user: bot, commit_id: "b".repeat(40) }]);
    if (path.endsWith("/check-runs")) return Response.json({ total_count: 1, check_runs: [check] });
    return Response.json(pull);
  };
  const run = (advisory: number[]) =>
    follow("org/example", 5, "fake", { ...external, reviewers: [], advisory }, request);
  const result = await run([20, 21, 22]);
  assert.equal(result.step, "wait-owners");
  assert.match(result.coverage ?? "", /Bot 20.*2 review submissions.*0 inline/);
  assert.match(result.coverage ?? "", /Review body.*#pullrequestreview-71/);
  assert.match(result.coverage ?? "", /Review report.*#issuecomment-7/);
  assert.match(result.coverage ?? "", /Quota.*#issuecomment-8/);
  assert.match(result.coverage ?? "", /Requirements.*#issuecomment-9/);
  assert.match(result.coverage ?? "", /Bot 22.*0 review/);
  assert.doesNotMatch(
    result.coverage ?? "",
    /everyone|private|approved|issuecomment-1|pullrequestreview-73/,
  );
  ownerApproved = true;
  assert.equal((await run([20, 21, 22])).step, "ready-for-human");
  await assert.rejects(run([20, 20]));
  partial = true;
  assert.match((await run([20])).coverage ?? "", /incomplete/i);
});

test("follow-up, recovery and remediation use the reviewed timer and repeat detection revision", async () => {
  const { readFileSync } = await import("node:fs");
  const { parse } = await import("yaml");
  for (const file of [
    "examples/follow.yml",
    ".github/workflows/follow.yml",
    "examples/follow-recovery.yml",
    "examples/remediation.yml",
    ".github/workflows/remediation.yml",
  ]) {
    const workflow = parse(readFileSync(file, "utf8"));
    const step = (workflow.jobs.follow ?? workflow.jobs.fix).steps.find(
      (entry: { with?: { repository?: string } }) => entry.with?.repository === "hexybot/hexybot",
    );
    assert.equal(step?.with?.ref, "ed3c3b0e9d17c9be17ddf607aeb11054f04da7c3", file);
  }
});

test("follow-up names blocking checks and links only uniquely matched runs", async () => {
  const { follow } = await import("../src/follow.ts");
  const rules = {
    ...external,
    checks: [...external.checks, { name: "API", app: 42 }],
  };
  const ci = { ...check, id: 12, details_url: "https://example.org/untrusted" };
  const api = { ...check, id: 13, name: "API" };
  const pull = {
    number: 5,
    user: { id: 1 },
    draft: true,
    state: "open",
    mergeable: true,
    head: { sha },
    base: { sha: "c".repeat(40) },
  };
  let mergeable = true;
  let moved = false;
  let partial = false;
  type CheckRun = Omit<typeof check, "app"> & { app: { id: number } | null; id?: number };
  const run = (checks: CheckRun[]) => {
    let pullReads = 0;
    const request: typeof fetch = async (url, init) => {
      assert.equal(init?.method, "GET");
      const path = new URL(String(url)).pathname;
      if (path.endsWith("/reviews")) return Response.json(approved.reviews);
      if (path.endsWith("/comments")) return Response.json([]);
      if (path.endsWith("/check-runs"))
        return Response.json({ total_count: checks.length + Number(partial), check_runs: checks });
      assert.ok(path.endsWith("/pulls/5"));
      return Response.json({
        ...pull,
        mergeable,
        head: { sha: ++pullReads > 1 && moved ? "b".repeat(40) : sha },
      });
    };
    return follow("org/example", 5, "fake", rules, request);
  };
  const { followSummary } = await import("../src/follow.ts");
  for (const conclusion of ["cancelled", "stale", "neutral", "skipped"]) {
    const stopped = { ...ci, conclusion };
    const result = await run([stopped, api]);
    assert.equal(result.step, "wait-ci");
    assert.match(followSummary(5, result), /Next responsible role.*PR author/);
    for (const other of [
      { ...stopped, head_sha: "b".repeat(40) },
      { ...stopped, app: { id: 21 } },
      { ...stopped, status: "in_progress" },
    ]) {
      assert.match(followSummary(5, await run([other, api])), /Next responsible role.*Required CI/);
    }
  }
  const fallback = "https://github.com/org/example/pull/5/checks";
  const cases = [
    [[{ ...ci, conclusion: "failure" }, api], "fix-ci", "CI", /failed/i, 12],
    [[ci, { ...api, conclusion: "failure" }], "fix-ci", "API", /failed/i, 13],
    [[{ ...ci, status: "in_progress" }, api], "wait-ci", "CI", /in progress/i, 12],
    [[api], "wait-ci", "CI", /no result/i, undefined],
    [[{ ...ci, app: { id: 21 } }, api], "wait-ci", "CI", /different app/i, undefined],
    [[{ ...ci, head_sha: "b".repeat(40) }, api], "wait-ci", "CI", /different revision/i, undefined],
    [[ci, { ...ci, id: 99 }, api], "wait-ci", "CI", /multiple/i, undefined],
    [[{ ...ci, conclusion: "skipped" }, api], "wait-ci", "CI", /skipped/i, 12],
    [[{ ...ci, id: -1, conclusion: "failure" }, api], "fix-ci", "CI", /failed/i, undefined],
  ] as const;
  for (const [checks, step, name, reason, id] of cases) {
    const result = await run([...checks]);
    assert.equal(result.step, step);
    const summary = result.checkSummary ?? "";
    const names = [...summary.matchAll(/^- \*\*(.+?)\*\* ·/gm)].map((line) => line[1]);
    assert.deepEqual(names, [name]);
    assert.match(summary, reason);
    const destinations = [...summary.matchAll(/\]\(([^)]+)\)/g)].map((link) => link[1]);
    assert.deepEqual(destinations, [id ? `${fallback}?check_run_id=${id}` : fallback]);
  }
  const ready = await run([ci, api]);
  assert.equal(ready.step, "draft-ready");
  assert.equal(ready.checkSummary, undefined);
  mergeable = false;
  const conflicted = await run([
    { ...ci, conclusion: "failure" },
    { ...api, status: "queued" },
  ]);
  assert.equal(conflicted.step, "resolve-conflict");
  assert.match(conflicted.checkSummary ?? "", /CI.*Failed.*\n- \*\*API\*\*.*Pending/);
  assert.equal((await run([ci, api])).checkSummary, undefined);
  const badApp = await run([{ ...ci, app: null }, api]);
  assert.equal(badApp.step, "resolve-conflict");
  assert.equal(badApp.checkSummary, undefined);
  mergeable = true;

  partial = true;
  await assert.rejects(() => run([ci, api]));
  partial = false;
  moved = true;
  await assert.rejects(() => run([ci, api]));
});

test("follow-up identifies who can move the current revision forward", async () => {
  const { followActor, followSummary } = await import("../src/follow.ts");
  assert.equal(followActor("closed"), undefined);
  assert.equal(followActor("wait-ci"), "Required CI");
  assert.equal(followActor("changes-requested"), "PR author");
  assert.equal(followActor("wait-review"), "Configured reviewer");
  assert.equal(followActor("wait-owners"), "Independent owner");
  const summary = followSummary(42, {
    step: "inspect-feedback",
    sha,
    checkSummary: "",
    coverage: "",
  });
  assert.match(summary, /Next responsible role.*PR author/);
  assert.match(summary, new RegExp(sha.slice(0, 12)));
});

test("optional recovery runs one read-only batch and obsolete automatic reviews cancel per PR", () => {
  const scan = readFileSync("examples/follow-recovery.yml", "utf8");
  assert.match(scan, /HEXYBOT_FOLLOW_RECOVERY/);
  assert.match(scan, /isTracked/);
  assert.doesNotMatch(scan, /write|sleep |pull_request_target/);
  const review = readFileSync(".github/workflows/hexybot.yml", "utf8");
  assert.match(review, /group: hexybot-review-.*github.event.pull_request.number.*github.run_id/);
});
