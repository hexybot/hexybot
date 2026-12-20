import { execFile } from "node:child_process";
import { appendFileSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { policy } from "../src/automation/policy.ts";
import { parseTrustedSpecBotsEnv } from "../src/automation/spec-handoff.ts";
import { draftSource } from "../src/connectors/source.ts";
import { draftProgress } from "../src/drafts/presentation.ts";
import { type Recovery, resume } from "../src/drafts/recovery.ts";
import { shaPattern } from "../src/drafts/tree.ts";
import { AppInstallationAccessError, mintAppToken, revokeAppToken } from "../src/github/app.ts";
import { jobProgress } from "../src/github/job-progress.ts";
import { OwnershipHold } from "../src/github/ownership.ts";
import { acknowledge } from "../src/github/reactions.ts";
import { hostedDraft, QaEvidenceGoalLimit } from "../src/hosted-draft.ts";
import { details } from "../src/presentation.ts";
import { chat, route } from "../src/review.ts";
import { setup, teamEngine } from "../src/teams.ts";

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
  const kind = required("GITHUB_EVENT_NAME");
  const event = JSON.parse(readFileSync(required("GITHUB_EVENT_PATH"), "utf8"));
  const attempt = Number(required("GITHUB_RUN_ATTEMPT"));
  const gateway =
    kind === "workflow_dispatch" && event.inputs?.gateway_comment
      ? {
          base: required("GITHUB_SHA"),
          comment: Number(event.inputs.gateway_comment),
          actor: required("HEXYBOT_GATEWAY_ACTOR"),
        }
      : undefined;
  const restoreKey = process.env.HEXYBOT_CHECKPOINT_KEY;
  if (attempt !== 1 && (!restoreKey || attempt > 3 || kind === "issues"))
    throw new Error("Run cannot resume");
  const comment =
    kind === "issue_comment" &&
    event.action === "created" &&
    /^@hexybot approve(?: [a-f0-9]{64})?$/.test(event.comment.body) &&
    event.comment.user.type === "User";
  const repair =
    kind === "issues" && event.action === "opened" && process.env.HEXYBOT_AUTO_BUGS !== "false";
  if (
    kind !== "workflow_dispatch" &&
    ((!comment && !repair) ||
      event.issue.pull_request ||
      event.issue.number !== Number(required("HEXYBOT_ISSUE")))
  )
    throw new Error("Unexpected event.");
  const settings = JSON.parse(required("HEXYBOT_DRAFT_POLICY"));
  if (process.env.HEXYBOT_TRUSTED_SPEC_BOTS && settings.trustedSpecBots === undefined)
    settings.trustedSpecBots = parseTrustedSpecBotsEnv(process.env.HEXYBOT_TRUSTED_SPEC_BOTS);
  const p = policy(settings);
  const team = process.env.HEXYBOT_ORCHESTRATION ? setup(process.env).draft : undefined;
  const gitWriteToken = process.env.HEXYBOT_GIT_WRITE_TOKEN;
  let recovery: Recovery | undefined;
  let token: string | undefined;
  let feedback: string | undefined;
  let finish: Awaited<ReturnType<typeof acknowledge>> | undefined;
  const source = draftSource(
    required("HEXYBOT_ISSUE"),
    kind === "workflow_dispatch" ? process.env : {},
  );
  const feedbackToken = async () =>
    (feedback ??= await mintAppToken(
      Number(required("HEXYBOT_APP_ID")),
      p.installation,
      p.repoId,
      required("HEXYBOT_APP_PRIVATE_KEY"),
      { issues: "write" },
    ));
  const update =
    typeof source === "number" ? jobProgress("draft", source, feedbackToken) : undefined;
  let recheck: (() => Promise<void>) | undefined;
  let completed = false;

  const quorum = Number(process.env.HEXYBOT_APPROVALS || 1);
  const { stdout } = await promisify(execFile)("git", ["rev-parse", "HEAD"], { timeout: 5000 });
  const pin = stdout.trim();
  if (!shaPattern.test(pin)) throw new Error("Invalid HexyBot checkout revision.");
  appendFileSync(
    required("GITHUB_STEP_SUMMARY"),
    `HexyBot checkout \`${pin}\` · Run ${required("GITHUB_RUN_ID")} · Attempt ${attempt}\n\n`,
  );
  try {
    const result = await hostedDraft({
      appId: Number(process.env.HEXYBOT_APP_ID),
      progress: async (stage, tree) => {
        try {
          appendFileSync(required("GITHUB_STEP_SUMMARY"), draftProgress(stage, tree));
        } catch {
          console.warn("Draft progress could not be recorded.");
        }
        if (recheck) await update?.(stage, recheck);
      },
      outcome: (report) =>
        appendFileSync(
          required("GITHUB_STEP_SUMMARY"),
          `### Draft outcome\n\n\`\`\`json\n${JSON.stringify(report, null, 2)}\n\`\`\`\n\n`,
        ),
      compliance: process.env.HEXYBOT_COMPLIANCE === "true",
      quorum,
      recovery:
        restoreKey && !repair
          ? (approval) => {
              const dir = required("RUNNER_TEMP");
              const path = join(dir, "hexybot-next.bin");
              const old = join(dir, "hexybot-previous", "hexybot-next.bin");
              if (attempt > 1 && statSync(old).size > 400000) throw new Error();
              recovery = resume(
                restoreKey,
                { approval, run: required("GITHUB_RUN_ID"), repoId: p.repoId },
                attempt,
                attempt === 1 ? undefined : readFileSync(old),
                (bytes) => {
                  writeFileSync(`${path}.tmp`, bytes, { mode: 0o600, flag: "wx" });
                  renameSync(`${path}.tmp`, path);
                },
              );
              return recovery;
            }
          : undefined,
      team,
      started: async (authorize) => {
        recheck = authorize;
        if (typeof source !== "number" || process.env.HEXYBOT_REACTIONS === "false") return;
        try {
          const target = comment ? event.comment.id : (gateway?.comment ?? { issue: source });
          finish = await acknowledge(p.repo, target, await feedbackToken());
        } catch (error) {
          console.warn(
            error instanceof AppInstallationAccessError
              ? `Issue reactions unavailable. ${error.message}`
              : "Issue reactions unavailable.",
          );
        }
      },
      repo: required("GITHUB_REPOSITORY"),
      repoId: Number(required("GITHUB_REPOSITORY_ID")),
      ref: required("GITHUB_REF"),
      actor: required("GITHUB_ACTOR"),
      triggeringActor: required("GITHUB_TRIGGERING_ACTOR"),
      issue: source,
      approval: process.env.HEXYBOT_APPROVAL || undefined,
      gateway,
      qaEvidence: kind === "workflow_dispatch" ? event.inputs?.qa_evidence || undefined : undefined,
      policy: settings,
      decision: comment
        ? {
            base: required("GITHUB_SHA"),
            title: event.issue.title,
            body: event.issue.body,
            comment: event.comment.id,
          }
        : undefined,
      repair: repair
        ? { base: required("GITHUB_SHA"), rule: JSON.parse(required("HEXYBOT_REPAIR")) }
        : undefined,
      gitWriteToken,
      readToken: required("GH_TOKEN"),
      engine: (system, data, signal) =>
        team
          ? teamEngine(
              team.members,
              (m) =>
                chat(m, required(m.secret.replace("HEXYBOT_MODEL_KEY", "HEXYBOT_DRAFT_MODEL_KEY"))),
              "draft",
              recovery?.steps,
            )(system, data, signal)
          : chat(
              route(p.routes.draft.provider, p.routes.draft.model),
              required("HEXYBOT_DRAFT_MODEL_KEY"),
            )(system, data, signal),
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

    completed = !!result.url;
    const next = result.url
      ? `[Review the draft](${result.url}). The configured checks passed. Please confirm required CI before merging.`
      : quorum > 1
        ? `${quorum} distinct owners must each comment \`@hexybot approve ${result.approval}\` on the issue.`
        : `After reviewing the request and file scope, copy this approval digest into a second dispatch.\n\n\`${result.approval}\``;
    const list = (paths?: string[]) => paths?.map((p) => `\`${p}\``).join(", ") || "none";
    appendFileSync(
      required("GITHUB_STEP_SUMMARY"),
      `${[
        `## ${result.url ? "Draft ready for review" : "Draft awaiting approval"} · ${typeof result.issue === "number" ? "Issue #" : ""}${result.issue}`,
        `**Editable files** · ${list(result.paths)}`,
        ...(result.createPaths?.length
          ? [`**Allowed creations** · ${list(result.createPaths)}`]
          : []),
        ...(result.deletePaths?.length
          ? [`**Allowed removals** · ${list(result.deletePaths)}`]
          : []),
        ...(result.qaEvidenceIncluded
          ? ["The approval digest includes the reviewed QA evidence."]
          : []),
        next,
        details(
          "Draft details",
          `Base \`${result.base}\``,
          `Verifier \`${result.verifier}\``,
          `Verification suites · ${result.verificationSuites}`,
          `Acceptance criteria · ${result.acceptanceCriteria.join(", ") || "none"}`,
          ...(result.url ? [`Approval digest \`${result.approval}\``] : []),
          `Read-only context · ${list(result.contextPaths)}`,
          team
            ? `Team ${team.name} · ${team.members.map((m) => `${m.profile} (${m.provider}/${m.model})`).join(", ")} · up to ${team.calls} calls`
            : `Provider \`${result.provider} / ${result.model}\``,
        ),
      ].join("\n\n")}\n`,
    );
  } finally {
    if (recheck) await update?.(completed ? "finished" : "stopped", recheck);
    await finish?.(completed);
    if (feedback)
      await revokeAppToken(feedback).catch(() =>
        console.warn("Feedback token revocation unconfirmed."),
      );
    if (token)
      await revokeAppToken(token).catch(() =>
        console.warn("App token revocation could not be confirmed."),
      );
  }
}

try {
  await main().catch((error) => {
    if (!(error instanceof OwnershipHold)) throw error;
    appendFileSync(
      required("GITHUB_STEP_SUMMARY"),
      "Draft paused for ownership review. Check assignment, linked PRs and HexyBot labels before approving again.\n",
    );
  });
} catch (error) {
  const location =
    error instanceof Error
      ? error.stack?.match(/src\/(?:drafts\/|github\/)?[a-z-]+\.ts:\d+:\d+/g)
      : undefined;
  if (location) console.error(location.slice(0, 4).join(" "));
  if (error instanceof AppInstallationAccessError) console.error(error.message);
  console.error(
    error instanceof QaEvidenceGoalLimit
      ? error.message
      : "I couldn’t confirm draft publication. Check for an existing draft first, then verify the approval, current base and configured checks before retrying.",
  );
  process.exitCode = 1;
}
