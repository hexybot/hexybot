import assert from "node:assert/strict";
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
