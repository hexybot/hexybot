import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { parse } from "yaml";

test("all job scenes include light and dark one-shot GIFs with static fallbacks", () => {
  for (const scene of ["branch", "flutter", "build", "check", "plan", "deliver"]) {
    for (const theme of ["light", "dark"]) {
      const path = "assets/motion/" + scene + "-" + theme;
      const gif = readFileSync(path + ".gif");
      assert.equal(gif.subarray(0, 6).toString(), "GIF89a");
      assert.equal(gif.at(-1), 59);
      assert.ok(!gif.includes("NETSCAPE2.0") && gif.length < 200000);
      const still = readFileSync(path + ".png");
      assert.equal(still.readUInt32BE(16), gif.readUInt16LE(6));
      assert.equal(still.readUInt32BE(20), gif.readUInt16LE(8));
    }
  }
});

test("progress is opt-in and isolated from PR preparation, inference and draft previews", () => {
  for (const dir of [".github/workflows", "examples"]) {
    const jobs = parse(
      readFileSync(dir + (dir === "examples" ? "/review.yml" : "/hexybot.yml"), "utf8"),
    ).jobs;
    assert.equal(jobs.progress.needs, "prepare");
    assert.match(jobs.progress.if, /HEXYBOT_PROGRESS == 'true'/);
    assert.match(jobs.finish.if, /always\(\)/);
    assert.deepEqual(jobs.progress.concurrency, jobs.finish.concurrency);
    assert.deepEqual(jobs.progress.concurrency, {
      group:
        "hexybot-progress-${{ github.event.issue.number || github.event.pull_request.number }}",
      queue: "max",
    });
    assert.equal(jobs.progress.environment, "hexybot-publish");
    assert.doesNotMatch(JSON.stringify([jobs.progress, jobs.finish]), /secrets\.HEXYBOT_MODEL/);
    assert.doesNotMatch(JSON.stringify([jobs.prepare, jobs.reason]), /HEXYBOT_APP_PRIVATE_KEY/);
    for (const name of ["hosted-draft", "issue-intake"]) {
      const j = parse(readFileSync(dir + "/" + name + ".yml", "utf8")).jobs;
      assert.doesNotMatch(JSON.stringify(j.preview ?? j.tidy), /HEXYBOT_PROGRESS/);
      assert.match(JSON.stringify(j.draft), /vars.HEXYBOT_PROGRESS/);
    }
  }
});

test("a forbidden review reaction warns without claiming a reaction or hiding other failures", () => {
  for (const file of [".github/workflows/hexybot.yml", "examples/review.yml"]) {
    const job = parse(readFileSync(file, "utf8")).jobs.acknowledge;
    assert.deepEqual(job.permissions, { issues: "write" });
    const run = (status: number) =>
      spawnSync(
        "bash",
        [
          "-eo",
          "pipefail",
          "-c",
          `
      gh(){ echo "HTTP/2.0 ${status} Failure"; return 1; }
      ${job.steps[0].run}
    `,
        ],
        {
          env: {
            PULL: "7",
            RESULT: "success",
            GITHUB_REPOSITORY: "org/repo",
            GITHUB_OUTPUT: "/dev/stdout",
          },
          encoding: "utf8",
        },
      );
    const denied = run(403);
    assert.equal(denied.status, 0);
    assert.match(denied.stdout, /::warning::/);
    assert.doesNotMatch(denied.stdout, /eyes=/);
    assert.equal(run(500).status, 1);
  }
});
