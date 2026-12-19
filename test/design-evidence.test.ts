import assert from "node:assert/strict";
import { test } from "node:test";
import { publishEvidence } from "../src/github/design-evidence.ts";

test("publishes once, updates its own summary, and rejects stale or revoked evidence", async () => {
  const base = "a".repeat(40);
  const head = "b".repeat(40);
  const repo = "test/design";
  const scope = { repo, repoId: 1, pull: 2, issue: 6, base, head };
  const evidence = {
    run: 3,
    attempt: 1,
    artifact: 4,
    width: 375,
    height: 800,
    before: { overflow: false, errors: 0 },
    after: { overflow: true, errors: 0 },
    changedPixels: 100,
    files: ["after.webm", "trace.zip"],
  };
  let currentHead = head;
  let privateRepo = true;
  let loseIssueWrite = true;
  const comments = new Map<number, Record<string, unknown>>();
  const writes: string[] = [];
  const request: typeof fetch = async (url, init) => {
    const location = new URL(String(url));
    const path = location.pathname.replace(`/repos/${repo}`, "");
    if (path === "")
      return Response.json({
        id: 1,
        full_name: repo,
        private: privateRepo,
        visibility: privateRepo ? "private" : "public",
        archived: false,
      });
    if (path === "/pulls/2")
      return Response.json({
        number: 2,
        state: "open",
        base: { repo: { id: 1 }, sha: base },
        head: { repo: { id: 1 }, sha: currentHead },
      });
    if (path === "/issues/6") return Response.json({ number: 6, state: "open" });
    if (path === "/actions/artifacts/4")
      return Response.json({
        id: 4,
        name: "hexybot-design-2-1",
        expired: false,
        expires_at: "2099-01-01T00:00:00Z",
        workflow_run: { id: 3, repository_id: 1 },
      });
    if (init?.method === "POST" || init?.method === "PATCH") {
      const body = JSON.parse(String(init.body)).body;
      const id = path === "/issues/6/comments" || path === "/issues/comments/8" ? 8 : 7;
      comments.set(id, { id, body, user: { login: "github-actions[bot]", type: "Bot" } });
      writes.push(`${init.method} ${path}`);
      if (id === 8 && loseIssueWrite) {
        loseIssueWrite = false;
        throw Error("Response lost after write");
      }
      return Response.json({}, { status: init.method === "POST" ? 201 : 200 });
    }
    if (path === `/commits/${head}/statuses`) {
      if (!location.searchParams.has("page")) {
        return Response.json([], {
          headers: { link: `<${location.href}&page=2>; rel="next"` },
        });
      }
      return Response.json([
        {
          context: "UI Review",
          state: "success",
          creator: { id: 19 },
          target_url: "https://www.chromatic.com/build?appId=project-a&number=2",
        },
      ]);
    }
    if (path === "/issues/2/comments" || path === "/issues/6/comments") {
      const previous = comments.get(path === "/issues/2/comments" ? 7 : 8);
      if (previous && !location.searchParams.has("page")) {
        return Response.json([], {
          headers: { link: `<${location.href}&page=2>; rel="next"` },
        });
      }
      return Response.json(
        previous
          ? [previous]
          : [{ id: 1, body: "<!-- hexybot-design-v1 pr-2 -->", user: { login: "someone" } }],
      );
    }
    throw Error(`Unexpected GitHub request ${path}`);
  };
  await assert.rejects(publishEvidence(scope, evidence, "synthetic", request));
  assert.deepEqual(writes, ["POST /issues/2/comments", "POST /issues/6/comments"]);
  assert.match(String(comments.get(7)?.body), /head recording, head trace/);
  assert.match(String(comments.get(7)?.body), /Horizontal overflow \| No \| Yes/);
  assert.match(String(comments.get(7)?.body), /actions\/runs\/3\/artifacts\/4/);
  await publishEvidence(scope, evidence, "synthetic", request);
  assert.equal(writes.length, 2);
  await publishEvidence(scope, { ...evidence, changedPixels: 101 }, "synthetic", request);
  assert.deepEqual(writes.slice(2), ["PATCH /issues/comments/7", "PATCH /issues/comments/8"]);
  assert.match(String(comments.get(7)?.body), /101 pixels changed/);
  assert.match(String(comments.get(8)?.body), /101 pixels changed/);
  await publishEvidence({ ...scope, chromatic: "not-json" }, evidence, "synthetic", request);
  assert.match(String(comments.get(7)?.body), /Chromatic status unavailable/);
  await publishEvidence(
    { ...scope, chromatic: { project: "project-a", producer: 19 } },
    evidence,
    "synthetic",
    request,
  );
  assert.match(String(comments.get(7)?.body), /Chromatic UI Review/);
  await publishEvidence(
    { ...scope, issue: undefined, proposeIssue: true },
    evidence,
    "synthetic",
    request,
  );
  const summary = String(comments.get(7)?.body);
  assert.match(summary, /Proposed Linear issue/);
  const [proposal, media] = [...summary.matchAll(/```json\n([\s\S]*?)\n```/g)].map(
    (match) => match[1],
  );
  assert.ok(proposal && media);
  const dispatch = JSON.parse(proposal);
  assert.equal(dispatch.event_type, "hexybot-linear-qa");
  assert.match(dispatch.client_payload.request_id, /^design-[0-9a-f]{24}$/);
  assert.deepEqual(Object.keys(dispatch.client_payload).sort(), [
    "description",
    "request_id",
    "title",
  ]);
  assert.deepEqual(JSON.parse(media), {
    run_id: 3,
    artifact_id: 4,
    pull: 2,
    attempt: 1,
    base,
    head,
    files: ["after.png"],
  });
  currentHead = "c".repeat(40);
  await assert.rejects(publishEvidence(scope, evidence, "synthetic", request));
  currentHead = head;
  privateRepo = false;
  await assert.rejects(publishEvidence(scope, evidence, "synthetic", request));
  assert.equal(writes.length, 9);
});

test("loads only the newest Chromatic status from the approved producer and project", async () => {
  const modulePath = "../src/github/design-evidence.ts";
  const { chromaticEvidence } = await import(modulePath);
  const head = "a".repeat(40);
  const trusted = { project: "project-a", producer: 19 };
  const rows = [
    {
      context: "UI Tests",
      state: "success",
      creator: { id: 20 },
      target_url: "https://www.chromatic.com/build?appId=project-a&number=3",
    },
    {
      context: "UI Tests",
      state: "failure",
      creator: { id: 19 },
      target_url: "https://www.chromatic.com/build?appId=project-b&number=3",
    },
    {
      context: "UI Tests",
      state: "pending",
      creator: { id: 19 },
      target_url: "https://www.chromatic.com/build?appId=project-a&number=2",
    },
    {
      context: "UI Tests",
      state: "success",
      creator: { id: 19 },
      target_url: "https://www.chromatic.com/build?appId=project-a&number=1",
    },
    {
      context: "UI Review",
      state: "success",
      creator: { id: 19 },
      target_url: "https://chromatic.com.invalid/build?appId=project-a&number=2",
    },
  ];
  const result = await chromaticEvidence(
    async (path: string) => {
      assert.equal(path, `/commits/${head}/statuses?per_page=100`);
      return rows;
    },
    head,
    trusted,
  );
  assert.deepEqual(result, [{ name: "UI Tests", state: "pending", url: rows[2]?.target_url }]);
});
