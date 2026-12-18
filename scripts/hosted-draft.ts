import { execFile } from "node:child_process";
import { appendFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { policy } from "../src/automation/policy.ts";
import { mintAppToken, revokeAppToken } from "../src/github/app.ts";
import { hostedDraft } from "../src/hosted-draft.ts";
import { chat } from "../src/review.ts";

function required(name: string) {
  const value = process.env[name];
  if (!value) throw new Error("Missing hosted draft setting.");
  return value;
}

async function pullImage(image: string) {
  const directory = await mkdtemp(join(tmpdir(), "hexy-docker-"));
  try {
    await promisify(execFile)(
      "docker",
      ["--config", directory, "--host", "unix:///var/run/docker.sock", "pull", image],
      { env: { PATH: process.env.PATH }, timeout: 120_000, maxBuffer: 65536 },
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

async function main() {
  if (required("GITHUB_EVENT_NAME") !== "workflow_dispatch") throw new Error("Dispatch required.");
  const settings: unknown = JSON.parse(required("HEXYBOT_DRAFT_POLICY"));
  const p = policy(settings);
  const gitWriteToken = process.env.HEXYBOT_GIT_WRITE_TOKEN;
  let token: string | undefined;
  try {
    const result = await hostedDraft({
      repo: required("GITHUB_REPOSITORY"),
      repoId: Number(required("GITHUB_REPOSITORY_ID")),
      ref: required("GITHUB_REF"),
      actor: required("GITHUB_ACTOR"),
      triggeringActor: required("GITHUB_TRIGGERING_ACTOR"),
      issue: Number(required("HEXYBOT_ISSUE")),
      approval: process.env.HEXYBOT_APPROVAL || undefined,
      policy: settings,
      gitWriteToken,
      readToken: required("GH_TOKEN"),
      engine: (system, data, signal) =>
        chat(p.routes.draft, required("HEXYBOT_DRAFT_MODEL_KEY"))(system, data, signal),
      prepareImage: pullImage,
      token: async () => {
        token = await mintAppToken(
          Number(required("HEXYBOT_APP_ID")),
          p.installation,
          p.repoId,
          required("HEXYBOT_APP_PRIVATE_KEY"),
          { contents: gitWriteToken ? "read" : "write", pull_requests: "write" },
        );
        return token;
      },
    });
    appendFileSync(
      required("GITHUB_STEP_SUMMARY"),
      `## HexyBot draft\n\nIssue #${result.issue} · base \`${result.base}\`\n\nProvider \`${result.provider} / ${result.model}\`\n\nEditable files: ${result.paths.map((path) => `\`${path}\``).join(", ")}\n\n${result.url ? `[Verified draft](${result.url})` : `Approval digest \`${result.approval}\`\n\nCopy the digest into a second dispatch after reviewing the issue and policy.`}\n`,
    );
  } finally {
    if (token)
      await revokeAppToken(token).catch(() =>
        console.warn("App token revocation could not be confirmed."),
      );
  }
}

try {
  await main();
} catch (error) {
  const location =
    error instanceof Error
      ? error.stack?.match(/src\/(?:drafts\/|github\/)?[a-z-]+\.ts:\d+:\d+/g)
      : undefined;
  if (location) console.error(location.slice(0, 4).join(" "));
  console.error(
    "Hosted draft stopped. Check the approver, default branch, issue revision, safety policy, model, verifier and App permissions.",
  );
  process.exitCode = 1;
}
