import assert from "node:assert/strict";
import { test } from "node:test";
import { acknowledge } from "../src/github/reactions.ts";

test("remove only the returned eyes reaction, even on a failed task", async () => {
  const seen: string[] = [];
  const request: typeof fetch = async (url, init) => {
    assert.equal(init?.redirect, "error");
    const route = new URL(String(url)).pathname;
    seen.push(init?.method === "POST" ? JSON.parse(String(init.body)).content : route);
    return init?.method === "POST"
      ? Response.json({ id: 91, content: "eyes" }, { status: 201 })
      : new Response(null, { status: 204 });
  };
  const finish = await acknowledge("org/repo", 123, "token", request);
  await finish();
  assert.deepEqual(seen, ["eyes", "/repos/org/repo/issues/comments/123/reactions/91"]);
});
test("a denied reaction cannot fail the actual task", async () => {
  const finish = await acknowledge(
    "org/repo",
    123,
    "test",
    async () => new Response(null, { status: 403 }),
  );
  await finish();
});

test("a pre-existing eyes reaction is left alone", async () => {
  let calls = 0;
  const finish = await acknowledge("org/repo", 123, "token", async (_url, init) => {
    calls++;
    assert.equal(init?.method, "POST");
    return Response.json({ id: 91, content: "eyes" });
  });
  await finish();
  assert.equal(calls, 1);
});

test("review acknowledgements are isolated from read-only preparation and inference", async () => {
  const { parse } = await import("yaml");
  const { readFileSync } = await import("node:fs");
  for (const file of [".github/workflows/hexybot.yml", "examples/review.yml"]) {
    const { jobs } = parse(readFileSync(file, "utf8"));
    assert.equal(jobs.prepare.permissions.issues, "read");
    assert.equal(jobs.acknowledge.needs, "prepare");
    assert.deepEqual(jobs.acknowledge.permissions, { issues: "write" });
    assert.match(jobs.acknowledge.if, /HEXYBOT_REACTIONS/);
    assert.match(
      jobs.acknowledge.if,
      /needs.prepare.result == 'success' \|\| \(github.event_name == 'issue_comment' && needs.prepare.result == 'failure'\)/,
    );
    assert.match(jobs.acknowledge.steps[0].run, /eyes/);
    assert.match(jobs.publish.if, /needs.prepare.result == 'success'/);
    assert.match(
      jobs.publish.if,
      /needs.reason.result == 'success' \|\| needs.reason.result == 'failure'/,
    );
    assert.ok(jobs.publish.needs.includes("acknowledge"));
    const start = jobs.acknowledge.steps[0];
    const finish = jobs.publish.steps.at(-1);
    assert.match(start.run, /201/);
    assert.match(jobs.acknowledge.outputs.eyes, /steps.reaction.outputs.eyes/);
    assert.match(finish.env.EYES, /needs.acknowledge.outputs.eyes/);
    assert.match(finish.run, /DELETE/);
    assert.match(finish.run, /confused/);
    assert.match(jobs.prepare.if, /@hexbot review/);
    assert.match(jobs.triage.if, /\/hexbot triage/);
  }
});

test("eyes follow the exact item and outcomes are reserved for command comments", async () => {
  for (const [target, path, outcome] of [
    [123, "issues/comments/123", true],
    [456, "issues/comments/456", false],
    [{ issue: 7 }, "issues/7", true],
    [{ reviewComment: 33 }, "pulls/comments/33", undefined],
  ] as const) {
    const events: string[] = [];
    const finish = await acknowledge("org/repo", target, "token", async (url, init) => {
      const route = String(url).split("/repos/org/repo/")[1];
      events.push((init?.body ? JSON.parse(String(init.body)).content : "delete") + " " + route);
      return init?.method === "POST"
        ? Response.json({ id: 9, content: "eyes" }, { status: 201 })
        : new Response(null, { status: 204 });
    });
    await finish(outcome);
    assert.deepEqual(events, [
      "eyes " + path + "/reactions",
      "delete " + path + "/reactions/9",
      ...(typeof target === "number"
        ? [(outcome ? "+1" : "confused") + " " + path + "/reactions"]
        : []),
    ]);
  }
});

test("automatic review feedback targets the PR and never leaves an approval on it", async () => {
  const { parse } = await import("yaml");
  const { readFileSync } = await import("node:fs");
  for (const file of [".github/workflows/hexybot.yml", "examples/review.yml"]) {
    const { jobs } = parse(readFileSync(file, "utf8"));
    const start = jobs.acknowledge.steps[0],
      finish = jobs.publish.steps.at(-1);
    for (const step of [start, finish]) {
      assert.match(step.env.PULL, /event.pull_request.number/);
      assert.match(step.run, /issues\/\$PULL/);
    }
    assert.match(finish.if, /needs.acknowledge.outputs.eyes/);
    assert.match(finish.run, /exit 0[\s\S]*reaction=confused/);
  }
});

test("superseded reviews can remove their own eyes even if publish never runs", async () => {
  const { parse } = await import("yaml");
  const { readFileSync } = await import("node:fs");
  const { execFileSync } = await import("node:child_process");
  for (const file of [".github/workflows/hexybot.yml", "examples/review.yml"]) {
    const { jobs } = parse(readFileSync(file, "utf8"));
    const job = jobs.cleanup;
    assert.ok(job, file);
    assert.deepEqual(job.needs, ["acknowledge", "publish"]);
    assert.match(job.if, /always\(\)/);
    assert.match(job.if, /cancelled\(\)/);
    assert.match(job.if, /needs.acknowledge.outputs.eyes != ''/);
    assert.deepEqual(job.permissions, { issues: "write" });
    assert.equal(job["continue-on-error"], true);
    assert.doesNotMatch(JSON.stringify(job), /secrets\.|HEXYBOT_PROGRESS/);
    const [step] = job.steps;
    assert.match(step.env.EYES, /needs.acknowledge.outputs.eyes/);
    assert.match(step.env.PULL, /event.pull_request.number/);
    assert.match(step.env.COMMENT, /event.comment.id/);
    for (const [eyes, comment, pull, path] of [
      ["93", "", "5", "issues/5"],
      ["94", "8", "", "issues/comments/8"],
      ["", "", "5", ""],
      ["93", "", "../5", ""],
      ["93/other", "", "5", ""],
    ] as const) {
      const output = execFileSync(
        "bash",
        ["-e", "-c", 'function gh() { echo "$*"; }\n' + step.run],
        {
          encoding: "utf8",
          env: { GITHUB_REPOSITORY: "org/repo", EYES: eyes, COMMENT: comment, PULL: pull },
        },
      );
      assert.equal(
        output.trim(),
        path ? `api --silent --method DELETE repos/org/repo/${path}/reactions/${eyes}` : "",
      );
    }
  }
});

test("a denied optional PR reaction warns without recording a receipt", async () => {
  const { parse } = await import("yaml");
  const { readFileSync } = await import("node:fs");
  const { spawnSync } = await import("node:child_process");
  for (const file of [".github/workflows/hexybot.yml", "examples/review.yml"]) {
    const script = parse(readFileSync(file, "utf8")).jobs.acknowledge.steps[0].run;
    for (const code of [403, 500]) {
      const result = spawnSync(
        "bash",
        ["-e", "-c", `gh(){ echo 'HTTP/2.0 ${code} Forbidden'; return 1; }\n${script}`],
        {
          encoding: "utf8",
          env: { PULL: "5", GITHUB_REPOSITORY: "org/repo", GITHUB_OUTPUT: "/dev/null" },
        },
      );
      assert.equal(result.status, code === 403 ? 0 : 1);
      if (code === 403) assert.match(result.stdout, /::warning::/);
    }
  }
});
