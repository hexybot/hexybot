import assert from "node:assert/strict";
import { test } from "node:test";
import { publishDesignGate } from "../src/github/design-evidence.ts";

test("posts the approved design gate only for fresh evidence and updates it on retry", async () => {
  const base = "a".repeat(40);
  const head = "b".repeat(40);
  const scope = { repo: "demo/design", repoId: 1, pull: 2, scenario: "mobile", base, head };
  const policy = { scenario: "mobile", noNewOverflow: true, maxChangedPixels: 180 };
  const evidence = {
    run: 3,
    attempt: 1,
    artifact: 4,
    width: 375,
    height: 800,
    changedPixels: 180,
    before: { overflow: false, errors: 1 },
    after: { overflow: true, errors: 1 },
  };
  let liveHead = head;
  let liveBase = base;
  let check: Record<string, unknown> | undefined;
  const writes: string[] = [];
  const fake: typeof fetch = async (url, init) => {
    const path = new URL(String(url)).pathname.replace("/repos/demo/design", "");
    if (path === "")
      return Response.json({
        id: 1,
        full_name: "demo/design",
        private: true,
        visibility: "private",
        archived: false,
        default_branch: "main",
      });
    if (path === "/commits/main") return Response.json({ sha: liveBase });
    if (path === "/pulls/2")
      return Response.json({
        number: 2,
        state: "open",
        base: { repo: { id: 1 }, sha: base, ref: "main" },
        head: { repo: { id: 1 }, sha: liveHead },
      });
    if (path === "/actions/artifacts/4")
      return Response.json({
        id: 4,
        name: "hexybot-design-2-1",
        expired: false,
        expires_at: "2099-01-01T00:00:00Z",
        workflow_run: { id: 3, repository_id: 1 },
      });
    if (path === `/commits/${head}/check-runs`)
      return Response.json({ check_runs: check ? [check] : [] });
    if (path === "/check-runs" || path === "/check-runs/5") {
      const body = JSON.parse(String(init?.body));
      writes.push(`${init?.method} ${path}`);
      check = { ...check, ...body, app: { slug: "github-actions" }, id: 5 };
      return Response.json({}, { status: path === "/check-runs" ? 201 : 200 });
    }
    throw Error(`Unexpected request ${path}`);
  };
  const latest = () => check;
  await publishDesignGate({ ...scope, scenario: "wide" }, evidence, policy, "synthetic", fake);
  assert.equal(writes.length, 0);
  await publishDesignGate(scope, evidence, policy, "synthetic", fake);
  assert.equal(latest()?.head_sha, head);
  assert.equal(latest()?.conclusion, "failure");
  assert.match(String(JSON.stringify(latest()?.output)), /New horizontal overflow/);
  await publishDesignGate(
    scope,
    { ...evidence, after: { overflow: false, errors: 1 } },
    policy,
    "synthetic",
    fake,
  );
  assert.equal(latest()?.conclusion, "success");
  const passing = { ...evidence, after: { overflow: false, errors: 1 } };
  await publishDesignGate(
    scope,
    { ...passing, after: { overflow: false, errors: 2 } },
    { ...policy, noNewBrowserErrors: true },
    "synthetic",
    fake,
  );
  assert.equal(latest()?.conclusion, "failure");
  assert.match(String(JSON.stringify(latest()?.output)), /More browser errors/);
  await publishDesignGate(scope, { ...passing, changedPixels: 181 }, policy, "synthetic", fake);
  assert.equal(latest()?.conclusion, "failure");
  assert.match(String(JSON.stringify(latest()?.output)), /exceeding the approved limit of 180/);
  liveHead = "c".repeat(40);
  await assert.rejects(publishDesignGate(scope, evidence, policy, "synthetic", fake));
  liveHead = head;
  liveBase = "d".repeat(40);
  await assert.rejects(publishDesignGate(scope, evidence, policy, "synthetic", fake));
  assert.deepEqual(writes, ["POST /check-runs", ...Array(3).fill("PATCH /check-runs/5")]);
});
