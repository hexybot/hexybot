import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { draft } from "../src/drafts/index.ts";
import type { Options } from "../src/drafts/workflow.ts";
import { nextStep } from "../src/follow.ts";

export const fixtureTree = "9dc7a3550965fc1c2af7f5501885ff861055c21d";

export function guard(
  data: Record<string, unknown>,
  repo: string,
  id: number,
  tree: string,
  expected: string,
) {
  assert.match(repo, /^[\w-]+\/hexybot-actions-sandbox$/);
  assert.ok(Number.isSafeInteger(id) && id > 0);
  assert.equal(data.full_name, repo);
  assert.equal(data.id, id);
  assert.equal(data.private, true);
  assert.equal(data.default_branch, "main");
  assert.equal(tree, expected);
}

export function decision(
  sha: string,
  author: number,
  checks: Record<string, unknown>[],
  review = false,
) {
  const owner = author === 1 ? 2 : 1;
  return nextStep(
    {
      sha,
      author,
      checks,
      state: "open",
      draft: true,
      conflict: false,
      comments: [],
      reviews: review
        ? [{ commit_id: sha, user: { id: owner, type: "User" }, state: "CHANGES_REQUESTED" }]
        : [],
    },
    { owners: [owner], approvals: 0, reviewers: [], checks: [{ name: "fixture", app: 15368 }] },
  );
}

async function pilot() {
  const [repo, id, confirm] = process.argv.slice(2);
  const token = process.env.GH_TOKEN;
  assert.ok(repo && token && confirm === "--create-and-close");
  assert.match(repo, /^[\w-]+\/hexybot-actions-sandbox$/);
  const start = Date.now();
  const signal = AbortSignal.timeout(360000);
  async function api(path: string, method = "GET", body?: object) {
    const response = await fetch("https://api.github.com/repos/" + repo + path, {
      method,
      redirect: "error",
      headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
      body: body && JSON.stringify(body),
      signal: AbortSignal.timeout(15000),
    });
    if (!response.ok) throw Error(method + " " + path + " returned " + response.status);
    return response.status === 204 ? null : response.json();
  }
  const main = await api("/commits/main");
  let ownedHead: string | undefined;
  const identity = async () =>
    guard(await api(""), repo, Number(id), main.commit.tree.sha, fixtureTree);
  await identity();
  const taskId = randomBytes(16).toString("hex");
  const branch = "hexybot/draft-" + taskId;
  const title = "Synthetic Actions pilot " + taskId;
  const issue = await api("/issues", "POST", { title });
  assert.ok(Number.isSafeInteger(issue.number));
  console.log({ issue: issue.number, branch });
  const path = "/issues/" + issue.number;
  const pulls = async () =>
    api("/pulls?state=all&head=" + encodeURIComponent(repo.split("/")[0] + ":" + branch));
  let writes = 0,
    lost = false,
    unexpectedWrites = 0,
    minutes = 0,
    passed = false,
    recovered = false;
  try {
    const options: Options = {
      repo,
      base: main.sha,
      taskId,
      issueNumber: issue.number,
      recordCommit: (sha) => {
        ownedHead = sha;
      },
      goal: "Update synthetic source",
      paths: ["source.txt"],
      token,
      signal,
      image: "node@sha256:deb5d6677935319519001805859a80efb24b45a7e9e291f574809f3b938eba6f",
      check: [
        "node",
        "-e",
        "require('node:assert').match(require('node:fs').readFileSync('source.txt','utf8'),/^(baseline|candidate|repaired)\\n$/)",
      ],
      authorize: async () => {
        const current = await api(path);
        assert.ok(
          current.state === "open" &&
            current.title === title &&
            current.user.id === issue.user.id &&
            !current.body,
        );
      },
      engine: async (_, input) =>
        JSON.stringify({
          edits: [
            {
              path: "source.txt",
              before: JSON.parse(input).files[0].before,
              content: "candidate\n",
            },
          ],
        }),
      request: async (url, init) => {
        const post = init?.method === "POST";
        if (post) writes++;
        const response = await fetch(url, init);
        if (post && String(url).endsWith("/git/refs") && response.status === 201 && !lost) {
          lost = true;
          await response.body?.cancel();
          throw Error("simulated lost response");
        }
        return response;
      },
    };
    await assert.rejects(draft(options), () => lost);
    assert.ok(lost);
    const before = writes;
    const result = await draft(options);
    recovered = true;
    unexpectedWrites = writes - before - 1;
    assert.equal(unexpectedWrites, 0);
    const list = await pulls();
    assert.equal(list.length, 1);
    const pr = list[0];
    assert.ok(
      pr.draft && pr.state === "open" && pr.html_url === result.url && pr.head.ref === branch,
    );
    assert.equal(pr.head.sha, ownedHead);
    console.log(result.url);
    async function expectCI(sha: string, expected: string) {
      for (;;) {
        signal.throwIfAborted();
        const checks = (await api("/commits/" + sha + "/check-runs")).check_runs;
        const step = decision(sha, pr.user.id, checks);
        if (step !== "wait-ci") {
          const job = checks.find((c: { name: string }) => c.name === "fixture");
          minutes += Math.ceil((Date.parse(job.completed_at) - Date.parse(job.started_at)) / 60000);
          console.log({ sha, step, elapsedMs: Date.now() - start });
          assert.equal(step, expected);

          if (expected === "draft-ready")
            assert.equal(decision(sha, pr.user.id, checks, true), "changes-requested");
          return;
        }
        await delay(5000);
      }
    }
    await expectCI(pr.head.sha, "fix-ci");
    const repair = await draft({
      ...options,
      outcome: (report) => {
        if (report.publication) ownedHead = report.publication.head;
      },
      base: pr.head.sha,
      taskId: randomBytes(16).toString("hex"),
      parent: { branch, pr: pr.number, update: true },
      engine: async (_, input) =>
        JSON.stringify({
          edits: [
            {
              path: "source.txt",
              before: JSON.parse(input).files[0].before,
              content: "repaired\n",
            },
          ],
        }),
    });
    assert.ok(ownedHead && ownedHead !== pr.head.sha);
    let updated = await api("/pulls/" + pr.number);
    for (let i = 0; i < 12 && updated.head.sha === pr.head.sha; i++) {
      await delay(2500);
      updated = await api("/pulls/" + pr.number);
    }
    assert.equal(updated.head.sha, ownedHead);
    assert.ok(updated.head.sha !== pr.head.sha && updated.head.ref === branch && updated.draft);
    assert.equal((await api("/git/commits/" + updated.head.sha)).tree.sha, repair.tree);

    await expectCI(updated.head.sha, "draft-ready");
    passed = true;
  } finally {
    await identity();
    try {
      for (const pr of await pulls()) {
        assert.ok(
          pr.head.repo.id === Number(id) &&
            pr.head.ref === branch &&
            pr.user.id === issue.user.id &&
            pr.head.sha === ownedHead &&
            pr.draft,
        );
        if (pr.state === "open") await api("/pulls/" + pr.number, "PATCH", { state: "closed" });
      }
      const refs = await api("/git/matching-refs/heads/" + branch);
      const ref = refs.find((r: { ref: string }) => r.ref === "refs/heads/" + branch);
      if (ref) {
        assert.ok(ownedHead && ref.object.sha === ownedHead);
        await api("/git/refs/heads/" + branch, "DELETE");
      }
    } finally {
      await api(path, "PATCH", { state: "closed" });
      console.log(
        JSON.stringify({
          passed,
          recovered,
          unexpectedWrites,
          estimatedJobMinutes: minutes,
          elapsedMs: Date.now() - start,
        }),
      );
    }
  }
}
if (import.meta.main) await pilot();
