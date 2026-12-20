import assert from "node:assert/strict";
import test from "node:test";
import { promote } from "../src/sources/promotion.ts";

test("only the approved draft with matching live refs and no open discussions can become ready", async () => {
  const sha = "a".repeat(40),
    base = "b".repeat(40);
  for (const change of [
    "none",
    "deferred",
    "required",
    "thread",
    "stale",
    "new-base",
    "review",
    "removed",
    "pages",
    "retarget",
    "merged",
    "foreign",
  ]) {
    let writes = 0;
    const request: typeof fetch = async (_url, init) => {
      const { query, variables } = JSON.parse(String(init?.body));
      if (query.includes("mutation")) {
        writes++;
        assert.equal(variables.id, "P1");
        return Response.json({
          data: {
            markPullRequestReadyForReview: {
              pullRequest: { id: "P1", headRefOid: sha, isDraft: false },
            },
          },
        });
      }
      return Response.json({
        data: {
          repository: {
            databaseId: 1,
            isPrivate: true,
            pullRequest: {
              id: "P1",
              state: change === "merged" ? "MERGED" : "OPEN",
              isDraft: true,
              headRefOid: change === "stale" ? base : sha,
              baseRefOid: change === "new-base" ? sha : base,
              baseRefName: change === "retarget" ? "other" : "main",
              headRefName: "hexybot/draft-" + "c".repeat(32),
              headRepository: { databaseId: change === "foreign" ? 2 : 1 },
              reviewDecision: ["deferred", "required"].includes(change)
                ? "REVIEW_REQUIRED"
                : change === "review"
                  ? "CHANGES_REQUESTED"
                  : "APPROVED",
              reviewThreads: {
                pageInfo: { hasNextPage: change === "pages" },
                nodes: [{ isResolved: change !== "thread" }],
              },
            },
          },
        },
      });
    };
    const run = () =>
      promote({
        reviewOnReady: change === "deferred" || change === "review",
        repo: "org/project",
        repoId: 1,
        pr: 2,
        sha,
        base,
        branch: "main",
        key: "c".repeat(64),
        token: "writer",
        request,
        authorize: async () => {
          if (change === "removed") throw Error("withdrawn");
        },
      });
    if (change === "none" || change === "deferred") await run();
    else await assert.rejects(run);
    assert.equal(writes, change === "none" || change === "deferred" ? 1 : 0);
  }
});

import { promotionSuites } from "../src/sources/promotion.ts";

test("promotion only defers the declared ready gate and requires independent verification", () => {
  const gate = { workflow: 11, jobs: ["Gate"], paths: ["**"] };
  const devices = {
    workflow: 12,
    jobs: ["iOS"],
    paths: ["src/**"],
    dispatch: { inputs: {} },
    evidence: true,
  };
  assert.deepEqual(promotionSuites([gate, devices], 11, ["Gate"]), [devices]);
  assert.throws(() => promotionSuites([gate], 11, ["Gate"]));
  assert.throws(() => promotionSuites([gate, devices], 11, ["Other"]));
  assert.throws(() => promotionSuites([gate, devices], 12, ["iOS"]));
  assert.throws(() => promotionSuites([gate, devices, { ...gate, workflow: 13 }], 11, ["Gate"]));
});

test("completion can verify a single PR workflow before promotion when it already passed", () => {
  const gate = { workflow: 11, jobs: ["Gate"], paths: ["**"], evidence: true };
  assert.deepEqual(promotionSuites([gate], 11, ["Gate"], true), [gate]);
  assert.throws(() => promotionSuites([{ ...gate, evidence: false }], 11, ["Gate"], true));
});
