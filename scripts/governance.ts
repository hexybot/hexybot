import { readFileSync } from "node:fs";
import { mintAppToken, revokeAppToken } from "../src/github/app.ts";
import { requireValue as ok, positiveId, Rest } from "../src/github/rest.ts";
import { approveReview, release } from "../src/governance.ts";

async function run() {
  const e = process.env;
  const event = JSON.parse(readFileSync(e.GITHUB_EVENT_PATH ?? "", "utf8"));
  const repo = e.GITHUB_REPOSITORY ?? "",
    id = Number(e.GITHUB_REPOSITORY_ID),
    token = e.GH_TOKEN ?? "";
  const settings = JSON.parse(e.HEXYBOT_GOVERNANCE ?? "");
  const actor = Number(e.GITHUB_ACTOR_ID);
  ok(
    e.GITHUB_EVENT_NAME === "workflow_dispatch" &&
      e.GITHUB_RUN_ATTEMPT === "1" &&
      e.GITHUB_REF === `refs/heads/${event.repository.default_branch}` &&
      e.GITHUB_ACTOR === e.GITHUB_TRIGGERING_ACTOR &&
      event.sender.type === "User" &&
      event.sender.id === actor &&
      positiveId(actor) &&
      Array.isArray(settings.operators) &&
      settings.operators.includes(actor) &&
      settings.repositoryId === id &&
      event.repository.id === id &&
      event.repository.full_name === repo &&
      /^[-\w]+\/[-\w.]+$/.test(repo) &&
      !repo.includes("..") &&
      token,
  );
  const { data } = await new Rest(token, fetch).json(
    `/repos/${repo}/collaborators/${encodeURIComponent(event.sender.login)}/permission`,
  );
  ok((data as { permission: string }).permission === "admin");
  const { operation, sha, pr, apply } = event.inputs;
  ok(operation === "release" || operation === "review");
  const config = settings[operation];
  const enabled = apply === "true";
  ok(!enabled || config.enabled === true);
  let app = "";
  try {
    const common = {
      repo,
      id,
      token,
      enabled,
      sha,
      checks: config.checks,
      write: async () => {
        if (operation === "release") return token;
        app = await mintAppToken(
          Number(e.HEXYBOT_APP_ID),
          config.installation,
          id,
          e.HEXYBOT_APP_PRIVATE_KEY ?? "",
          { pull_requests: "write" },
        );
        return app;
      },
    };
    return operation === "release"
      ? await release({ ...common, workflow: config.workflow, path: config.path })
      : await approveReview({
          ...common,
          pr: Number(pr),
          bot: config.bot,
          owners: config.owners,
          approvals: config.approvals,
          reviewers: config.reviewers,
          paths: config.paths,
        });
  } finally {
    if (app) await revokeAppToken(app);
  }
}
try {
  console.log("HexyBot governance", await run());
} catch {
  console.error(
    "Governance checks failed or publication could not be confirmed. Inspect GitHub before retrying.",
  );
  process.exitCode = 1;
}
