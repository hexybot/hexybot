import assert from "node:assert/strict";
import { test } from "node:test";
import { publishDesignGate } from "../src/github/design-evidence.ts";

test("keeps the required design status pending until the approved scenario finishes", async () => {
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
  const writes: Array<{ state: string; context: string; description: string }> = [];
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
    if (path === `/statuses/${head}`) {
      assert.equal(init?.method, "POST");
      writes.push(JSON.parse(String(init?.body)));
      return Response.json({}, { status: 201 });
    }
    throw Error(`Unexpected request ${path}`);
  };
  const publish = (
    input: unknown,
    phase: "pending" | "result" | "failed" = "result",
    config = policy,
  ) => publishDesignGate(scope, input, config, "synthetic", fake, phase);
  await publishDesignGate(
    { ...scope, scenario: "wide" },
    evidence,
    policy,
    "synthetic",
    fake,
    "pending",
  );
  assert.equal(writes.length, 0);
  const passing = { ...evidence, after: { overflow: false, errors: 1 } };
  await publish(passing);
  assert.equal(writes.at(-1)?.state, "success");
  await publish({ run: 3 }, "pending");
  assert.equal(writes.at(-1)?.state, "pending");
  await publish({ run: 3 }, "failed");
  assert.equal(writes.at(-1)?.state, "failure");
  assert.equal(writes[0]?.context, writes[2]?.context);
  await publish(evidence);
  assert.match(writes.at(-1)?.description ?? "", /New horizontal overflow/);
  const errorPolicy = { ...policy, noNewBrowserErrors: true };
  await publish({ ...passing, after: { overflow: false, errors: 2 } }, "result", errorPolicy);
  assert.equal(writes.at(-1)?.state, "failure");
  assert.match(writes.at(-1)?.description ?? "", /More browser errors/);
  assert.notEqual(writes.at(-1)?.context, writes[0]?.context);
  await publish({ ...passing, changedPixels: 181 });
  assert.match(writes.at(-1)?.description ?? "", /exceeding the approved limit of 180/);
  liveHead = "c".repeat(40);
  await assert.rejects(publish(evidence));
  liveHead = head;
  liveBase = "d".repeat(40);
  await assert.rejects(publish(evidence));
  assert.equal(writes.length, 6);
});
