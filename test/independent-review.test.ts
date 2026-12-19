import assert from "node:assert/strict";
import { test } from "node:test";
import { independentReview } from "../src/independent-review.ts";

const head = "a".repeat(40);
const repoId = 42;
const reviewer = 12;
const pull = {
  number: 5,
  draft: true,
  state: "open",
  user: { type: "Bot", id: 11 },
  head: { sha: head, ref: `hexybot/draft-${"b".repeat(32)}`, repo: { id: repoId } },
  base: { ref: "main", repo: { id: repoId } },
};
const file = {
  filename: "src/values.ts",
  additions: 1,
  deletions: 0,
  patch: "@@ -0,0 +1 @@\n+const values = [2, 10].sort();",
};

test("the independent reviewer requests one change against an eligible exact head", async () => {
  const submitted: unknown[] = [];
  let current = pull;
  let reviews: unknown[] = [];
  let changed = file;
  const run = () =>
    independentReview({
      repo: "org/project",
      repoId,
      branch: "main",
      pr: 5,
      head,
      author: 11,
      reviewer,
      paths: ["src/values.ts"],
      read: async (path) => ({
        data: path.includes("/files?") ? [changed] : path.includes("/reviews?") ? reviews : current,
        next: false,
      }),
      submit: async (review) => {
        submitted.push(review);
        return { user: { id: reviewer }, state: "CHANGES_REQUESTED", commit_id: head };
      },
    });
  assert.equal(await run(), true);
  assert.match(JSON.stringify(submitted[0]), /numeric comparator/);
  assert.equal((submitted[0] as { commit_id: string }).commit_id, head);
  reviews = [{ user: { id: reviewer }, commit_id: head }];
  assert.equal(await run(), false);
  reviews = [];
  changed = { ...file, filename: "src/outside.ts" };
  assert.equal(await run(), false);
  changed = { ...file, additions: 2 };
  assert.equal(await run(), false);
  changed = file;
  current = { ...pull, head: { ...pull.head, sha: "c".repeat(40) } };
  assert.equal(await run(), false);
  assert.equal(submitted.length, 1);
});
