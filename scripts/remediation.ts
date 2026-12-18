import { execFileSync } from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";
import { policy } from "../src/automation/policy.ts";
import { draft } from "../src/drafts/index.ts";
import { mintAppToken, revokeAppToken } from "../src/github/app.ts";
import { requireValue as ok } from "../src/github/rest.ts";
import { remedy } from "../src/remediation.ts";
import { chat, route } from "../src/review.ts";

async function main() {
  const e = process.env,
    event = JSON.parse(readFileSync(e.GITHUB_EVENT_PATH ?? "", "utf8"));
  const settings = JSON.parse(e.HEXYBOT_REMEDIATION ?? "");
  const p = policy(settings.policy);
  const manual = e.GITHUB_EVENT_NAME === "workflow_dispatch";
  ok(
    e.GITHUB_REF === `refs/heads/${event.repository.default_branch}` &&
      e.GITHUB_ACTOR === e.GITHUB_TRIGGERING_ACTOR &&
      e.GITHUB_RUN_ATTEMPT === "1" &&
      Number(e.HEXYBOT_APPROVALS || 1) === 1,
  );
  if (!manual)
    ok(
      e.GITHUB_EVENT_NAME === "workflow_run" &&
        event.workflow_run.conclusion === "success" &&
        event.workflow_run.event === "pull_request_review" &&
        event.workflow_run.path === ".github/workflows/follow.yml" &&
        event.workflow_run.pull_requests.length === 1,
    );
  const pr = manual ? event.inputs : event.workflow_run.pull_requests[0];
  if (manual) ok(typeof pr.goal === "string" && pr.goal.trim());
  const result = await remedy({
    repo: e.GITHUB_REPOSITORY ?? "",
    repoId: Number(e.GITHUB_REPOSITORY_ID),
    branch: event.repository.default_branch,
    pr: Number(manual ? pr.pr : pr.number),
    head: manual ? pr.head : pr.head.sha,
    actor: e.GITHUB_ACTOR ?? "",
    update: manual && pr.update === "true" && settings.update === true,
    goal: manual ? pr.goal : "",
    reviewers: settings.reviewers ?? [],
    author: settings.author,
    policy: settings.policy,
    readToken: e.GH_TOKEN ?? "",
    execute: async (options) => {
      execFileSync("docker", ["pull", p.image], {
        env: { PATH: e.PATH },
        stdio: "ignore",
        timeout: 120000,
      });
      const token = await mintAppToken(
        Number(e.HEXYBOT_APP_ID),
        p.installation,
        p.repoId,
        e.HEXYBOT_APP_PRIVATE_KEY ?? "",
        { contents: "read", pull_requests: "write" },
      );
      try {
        return (
          await draft({
            ...options,
            token,
            gitWriteToken: e.GH_TOKEN,
            signal: AbortSignal.timeout(480000),
            engine: chat(
              route(p.routes.draft.provider, p.routes.draft.model),
              e.HEXYBOT_DRAFT_MODEL_KEY ?? "",
            ),
          })
        ).url;
      } finally {
        await revokeAppToken(token);
      }
    },
  });
  appendFileSync(
    e.GITHUB_STEP_SUMMARY ?? "",
    result ? `[Verified follow-up](${result})\n` : "No eligible feedback.\n",
  );
}
try {
  await main();
} catch {
  console.error("Follow-up blocked or verification failed.");
  process.exitCode = 1;
}
