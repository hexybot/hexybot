import { appendFileSync, readFileSync } from "node:fs";
import { GitHub } from "./github.ts";
import { phase } from "./phases.ts";
import { chat, route } from "./review.ts";

function required(key: string) {
  const value = process.env[key];
  if (!value) throw new Error("Missing required input.");
  return value;
}

async function main() {
  const step = required("INPUT_PHASE");
  if (required("GITHUB_EVENT_NAME") !== "issue_comment" || required("GITHUB_RUN_ATTEMPT") !== "1")
    throw new Error();
  const ctx = {
    repo: required("GITHUB_REPOSITORY"),
    actor: required("GITHUB_ACTOR"),
    triggeringActor: required("GITHUB_TRIGGERING_ACTOR"),
    event: JSON.parse(readFileSync(required("GITHUB_EVENT_PATH"), "utf8")),
  };
  const config = route(required("INPUT_PROVIDER"), process.env.INPUT_MODEL);
  const run = { ctx, config, id: required("GITHUB_RUN_ID") };
  if (step === "reason") {
    const engine = chat(config, required("INPUT_MODEL-KEY"));
    const report = await phase({ ...run, step, engine, packet: required("INPUT_PACKET") });
    appendFileSync(required("GITHUB_OUTPUT"), `report=${report}\n`);
  } else if (step === "prepare" || step === "publish") {
    const api = new GitHub(required("INPUT_GITHUB-TOKEN"));
    if (step === "prepare") {
      const packet = await phase({ ...run, step, api });
      appendFileSync(required("GITHUB_OUTPUT"), `packet=${packet}\n`);
    } else await phase({ ...run, step, api, report: required("INPUT_REPORT") });
  } else throw new Error();
}

try {
  await main();
} catch {
  console.error(
    "::error::HexyBot could not complete the review. Check command authorization, run attempt, PR revision, provider credentials and response format. No approval was issued.",
  );
  process.exitCode = 1;
}
