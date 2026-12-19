import { appendFileSync, readFileSync } from "node:fs";
import { policy } from "../src/automation/policy.ts";
import { mintAppToken, revokeAppToken } from "../src/github/app.ts";
import { object, requireValue as ok, Rest } from "../src/github/rest.ts";
import { independentReview } from "../src/independent-review.ts";

const env = process.env;
const event = object(JSON.parse(readFileSync(env.GITHUB_EVENT_PATH ?? "", "utf8")));
const repository = object(event.repository);
const run = object(event.workflow_run);
const config = object(JSON.parse(env.HEXYBOT_REMEDIATION ?? ""));
const settings = policy(config.policy);
const repo = env.GITHUB_REPOSITORY ?? "";
const repoId = Number(env.GITHUB_REPOSITORY_ID);
const reviewer = Number(env.HEXYBOT_INDEPENDENT_REVIEWER_USER_ID);
const branch = String(repository.default_branch);

ok(
  env.GITHUB_EVENT_NAME === "workflow_run" &&
    env.GITHUB_REF === `refs/heads/${branch}` &&
    env.GITHUB_RUN_ATTEMPT === "1" &&
    repository.id === repoId &&
    repository.full_name === repo &&
    run.event === "pull_request" &&
    run.path === ".github/workflows/checks.yml" &&
    run.workflow_id === Number(env.HEXYBOT_INDEPENDENT_CHECKS_WORKFLOW) &&
    run.conclusion === "success" &&
    object(run.head_repository).id === repoId &&
    Array.isArray(run.pull_requests) &&
    run.pull_requests.length === 1 &&
    settings.repoId === repoId &&
    settings.repo === repo &&
    settings.enabled &&
    settings.mode === "approval" &&
    Array.isArray(config.reviewers) &&
    config.reviewers.includes(reviewer) &&
    typeof config.author === "number",
);
const pull = object(run.pull_requests[0]);
const source = object(pull.head);
const pr = Number(pull.number);
ok(run.head_sha === source.sha && run.head_branch === source.ref);
const request = new Rest(env.GH_TOKEN ?? "", fetch);
const submitted = await independentReview({
  repo,
  repoId,
  branch,
  pr,
  head: String(source.sha),
  author: config.author,
  reviewer,
  paths: settings.paths,
  read: (path) => request.json(path),
  submit: async (review) => {
    const token = await mintAppToken(
      Number(env.HEXYBOT_INDEPENDENT_APP_ID),
      Number(env.HEXYBOT_INDEPENDENT_INSTALLATION_ID),
      repoId,
      env.HEXYBOT_INDEPENDENT_APP_KEY ?? "",
      { pull_requests: "write" },
    );
    try {
      return (await new Rest(token, fetch).json(`/repos/${repo}/pulls/${pr}/reviews`, review)).data;
    } finally {
      await revokeAppToken(token);
    }
  },
});
appendFileSync(
  env.GITHUB_STEP_SUMMARY ?? "",
  submitted
    ? `The independent App requested changes on PR #${pr} at \`${String(source.sha)}\`.\n`
    : "No eligible deterministic change request was submitted.\n",
);
