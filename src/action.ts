import { appendFileSync, readFileSync } from "node:fs";
import { mintAppToken, revokeAppToken } from "./github/app.ts";
import { GitHubStatusError, object } from "./github/rest.ts";
import { GitHub } from "./github.ts";
import { offline } from "./offline.ts";
import { phase } from "./phases.ts";
import { catalog, selectReview } from "./profiles.ts";
import { chat, route } from "./review.ts";

function required(key: string) {
  const value = process.env[key];
  if (!value) throw new Error("Missing required input.");
  return value;
}

async function main() {
  const step = required("INPUT_PHASE");
  const appId = process.env.HEXYBOT_APP_ID;
  async function mint(repoId: number) {
    return mintAppToken(
      Number(appId),
      Number(required("HEXYBOT_INSTALLATION_ID")),
      repoId,
      required("HEXYBOT_APP_PRIVATE_KEY"),
      { issues: "write", pull_requests: "read" },
    );
  }
  if (step === "app-check") {
    if (required("GITHUB_EVENT_NAME") !== "workflow_dispatch") throw new Error();
    await revokeAppToken(await mint(Number(required("GITHUB_REPOSITORY_ID"))));
    console.log("HexyBot minted and revoked a repository-scoped App token.");
    return;
  }
  const event = JSON.parse(readFileSync(required("GITHUB_EVENT_PATH"), "utf8"));
  if (step === "offline") {
    const summary = await offline(
      process.cwd(),
      required("GITHUB_EVENT_NAME"),
      event,
      required("GITHUB_SHA"),
    );
    appendFileSync(required("GITHUB_STEP_SUMMARY"), `${summary}\n`);
    console.log(summary);
    return;
  }
  if (required("GITHUB_EVENT_NAME") !== "issue_comment" || required("GITHUB_RUN_ATTEMPT") !== "1")
    throw new Error();
  const profiles = catalog(
    route(required("INPUT_PROVIDER"), process.env.INPUT_MODEL),
    JSON.parse(process.env.HEXYBOT_REVIEW_PROFILES || "{}"),
  );
  const config = selectReview(object(event.comment).body, profiles);
  const ctx = {
    profile: config.profile,
    repo: required("GITHUB_REPOSITORY"),
    actor: required("GITHUB_ACTOR"),
    triggeringActor: required("GITHUB_TRIGGERING_ACTOR"),
    event,
  };

  const run = { ctx, config, id: required("GITHUB_RUN_ID") };
  if (step === "reason") {
    const engine = chat(config, required("INPUT_MODEL-KEY"));
    const report = await phase({ ...run, step, engine, packet: required("INPUT_PACKET") });
    appendFileSync(required("GITHUB_OUTPUT"), `report=${report}\n`);
  } else if (step === "prepare" || step === "publish") {
    let appToken: string | undefined;
    const app =
      step === "publish" && appId
        ? {
            id: Number(appId),
            token: async () => (appToken ??= await mint(Number(object(event.repository).id))),
          }
        : undefined;
    const api = new GitHub(required("INPUT_GITHUB-TOKEN"), fetch, app);
    if (step === "prepare") {
      const packet = await phase({ ...run, step, api });
      appendFileSync(required("GITHUB_OUTPUT"), `key=${config.secret}\npacket=${packet}\n`);
    } else {
      try {
        await phase({ ...run, step, api, report: required("INPUT_REPORT") });
      } finally {
        if (appToken)
          await revokeAppToken(appToken).catch(() =>
            console.warn("App token revocation could not be confirmed. The token will expire."),
          );
      }
    }
  } else throw new Error();
}

try {
  await main();
} catch (error) {
  if (error instanceof GitHubStatusError) console.error(`::error::${error.message}`);
  console.error(
    "::error::HexyBot could not complete the review. Check command authorization, run attempt, PR revision, profile, provider credentials and response format. No approval was issued.",
  );
  process.exitCode = 1;
}
