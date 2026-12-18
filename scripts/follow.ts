import { appendFileSync, readFileSync } from "node:fs";
import { follow } from "../src/follow.ts";

const env = process.env;
const event = JSON.parse(readFileSync(env.GITHUB_EVENT_PATH ?? "", "utf8"));
const number = Number(
  event.inputs?.pr ??
    event.issue?.number ??
    event.pull_request?.number ??
    event.workflow_run?.pull_requests?.[0]?.number,
);
const result = await follow(
  env.GITHUB_REPOSITORY ?? "",
  number,
  env.GH_TOKEN ?? "",
  JSON.parse(env.HEXYBOT_FOLLOW ?? ""),
);
appendFileSync(
  env.GITHUB_STEP_SUMMARY ?? "",
  `### HexyBot · PR #${number}\n\n**${result.step}** at \`${result.sha}\`. Advisory only.\n`,
);
console.log(result.step);
