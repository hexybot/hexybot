import { appendFileSync, readFileSync } from "node:fs";
import { follow, followActor, followText } from "../src/follow.ts";

const env = process.env;
const event = JSON.parse(readFileSync(env.GITHUB_EVENT_PATH ?? "", "utf8"));
const number = Number(
  event.inputs?.pr ??
    event.issue?.number ??
    event.pull_request?.number ??
    event.workflow_run?.pull_requests?.[0]?.number,
);
const rules = JSON.parse(env.HEXYBOT_FOLLOW ?? "");
const automatic = ["pull_request_review", "pull_request_review_comment", "workflow_run"].includes(
  env.GITHUB_EVENT_NAME ?? "",
);
const scope = automatic
  ? {
      repoId: Number(env.GITHUB_REPOSITORY_ID),
      branch: event.repository.default_branch,
      sha: event.pull_request?.head.sha ?? event.workflow_run?.pull_requests?.[0]?.head.sha,
      author: rules.author,
      tracked: rules.tracked,
    }
  : undefined;
if (scope && rules.repoId !== scope.repoId)
  throw Error("Follow policy is for a different repository.");
const result = await follow(
  env.GITHUB_REPOSITORY ?? "",
  number,
  env.GH_TOKEN ?? "",
  rules,
  fetch,
  scope,
);
const actor = followActor(result.step);
const sections = [
  `### HexyBot · PR #${number}`,
  actor && `**Next responsible role** · ${actor}`,
  followText(result.step),
  result.checkSummary,
  result.coverage,
  `Advisory · revision \`${result.sha.slice(0, 12)}\``,
];
appendFileSync(env.GITHUB_STEP_SUMMARY ?? "", `${sections.filter(Boolean).join("\n\n")}\n`);
console.log(result.step);
