import { appendFileSync } from "node:fs";
import { securityInbox } from "../src/maintenance/inbox.ts";

const {
  GITHUB_REPOSITORY: repo,
  HEXYBOT_ALERTS_TOKEN: token,
  GITHUB_STEP_SUMMARY: summary,
} = process.env;
if (!repo || !token || !summary) throw new Error("Missing security inbox settings.");
const { secrets, dependencies } = await securityInbox(repo, token);
appendFileSync(
  summary,
  `[Review private GitHub alerts](https://github.com/${repo}/security)\n\nSecret scanning coverage · ${secrets.coverage}\n\nDependabot coverage · ${dependencies.coverage}\n`,
);
if (
  [secrets, dependencies].some(
    (r) => r.coverage !== "current" || r.items.some((i) => i.priority === "urgent"),
  )
)
  process.exitCode = 1;
