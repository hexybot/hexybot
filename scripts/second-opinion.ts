import { appendFileSync, readFileSync } from "node:fs";
import { gunzipSync, gzipSync } from "node:zlib";
import { mintAppToken, revokeAppToken } from "../src/github/app.ts";
import { authority, canReview } from "../src/github/authority.ts";
import { object, requireValue as ok, positiveId, Rest } from "../src/github/rest.ts";
import { chat } from "../src/review.ts";
import { assess, bestProfile, inspect, render } from "../src/second-opinion.ts";

const env = process.env;
function get(key: string) {
  const value = env[key];
  ok(value);
  return value;
}
function output(value: unknown) {
  const encoded = gzipSync(JSON.stringify(value)).toString("base64");
  ok(encoded.length < 120000);
  appendFileSync(get("GITHUB_OUTPUT"), "packet=" + encoded + "\n");
}
function packet() {
  return JSON.parse(
    gunzipSync(Buffer.from(get("PACKET"), "base64"), { maxOutputLength: 512000 }).toString(),
  );
}

async function run() {
  const phase = process.argv[2];
  ok(get("GITHUB_RUN_ATTEMPT") === "1" && get("GITHUB_ACTOR") === get("GITHUB_TRIGGERING_ACTOR"));
  if (phase === "reason") {
    const result = await assess(packet(), async (...args) => {
      const profile = bestProfile(env);
      return chat(profile, get(profile.secret), fetch, undefined, env, "second-opinion")(...args);
    });
    output(result);
    return;
  }
  const repo = get("GITHUB_REPOSITORY"),
    repoId = Number(get("GITHUB_REPOSITORY_ID")),
    ownerId = Number(get("GITHUB_REPOSITORY_OWNER_ID"));
  const event = JSON.parse(readFileSync(get("GITHUB_EVENT_PATH"), "utf8"));
  const pr = !!(event.pull_request || event.issue?.pull_request);
  const enrolled = (key: string) => {
    const ids = JSON.parse(env[key] || "[]");
    return Array.isArray(ids) && ids.includes(ownerId + "/" + repoId);
  };
  ok(enrolled("HEXYBOT_REPOSITORIES") || (pr && enrolled("HEXYBOT_REVIEW_REPOSITORIES")));
  ok(
    pr
      ? env.HEXYBOT_REVIEW_MODE !== "off"
      : env.HEXYBOT_GITHUB_ISSUES === "true" && env.HEXYBOT_ISSUE_TRIAGE === "true",
  );
  const api = new Rest(get("GH_TOKEN"), fetch);
  const input = await inspect({
    api,
    event,
    repo,
    repoId,
    ownerId,
    name: get("GITHUB_EVENT_NAME"),
    actor: get("GITHUB_ACTOR"),
    access: async (pull) => {
      const policy = await authority(
        { repo, repoId, ownerId, bot: Number(env.HEXYBOT_BOT_ID || 0) },
        env.HEXYBOT_ORG_READ_TOKEN || "",
        JSON.parse(env.HEXYBOT_DISABLE || "[]"),
      );
      ok(canReview(pull, policy));
      return policy;
    },
  });
  if (phase === "prepare") return output(input);
  ok(phase === "publish");
  const body = render(input, packet());
  const token = env.HEXYBOT_APP_ID
    ? await mintAppToken(
        Number(env.HEXYBOT_APP_ID),
        Number(get("HEXYBOT_INSTALLATION_ID")),
        repoId,
        get("HEXYBOT_APP_PRIVATE_KEY"),
        pr ? { pull_requests: "write" } : { issues: "write" },
      )
    : undefined;
  try {
    const writer = token ? new Rest(token, fetch) : api;
    const response = await writer.json("/repos/" + repo + "/issues/" + input.n + "/comments", {
      body,
    });
    ok(positiveId(object(response.data).id));
  } finally {
    if (token) await revokeAppToken(token);
  }
}
run().catch(() => {
  console.error(
    "Second opinion stopped. Check request, access, evidence limits and model configuration.",
  );
  process.exitCode = 1;
});
