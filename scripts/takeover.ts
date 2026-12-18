import { execFileSync } from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";
import { policy } from "../src/automation/policy.ts";
import { digest } from "../src/core.ts";
import { draft } from "../src/drafts/index.ts";
import { authority } from "../src/github/authority.ts";
import { object, requireValue as ok, positiveId, Rest } from "../src/github/rest.ts";
import { release } from "../src/governance.ts";
import { chat } from "../src/review.ts";
import { pendingTakeover, recoveryTargets, takeover } from "../src/takeover.ts";

async function run() {
  const e = process.env;
  const event = JSON.parse(readFileSync(e.GITHUB_EVENT_PATH ?? "", "utf8"));
  const repo = e.GITHUB_REPOSITORY ?? "",
    repoId = Number(e.GITHUB_REPOSITORY_ID),
    ownerId = Number(e.GITHUB_REPOSITORY_OWNER_ID);
  const scope = { repo, repoId, ownerId };
  const settings = JSON.parse(e.HEXYBOT_TAKEOVER ?? "");
  const rules = JSON.parse(e.HEXYBOT_FOLLOW ?? "");
  const disabled = JSON.parse(e.HEXYBOT_DISABLE || "[]");
  const readToken = e.GH_TOKEN ?? "",
    orgToken = e.HEXYBOT_ORG_READ_TOKEN ?? "";
  ok(
    readToken &&
      orgToken &&
      positiveId(repoId) &&
      positiveId(ownerId) &&
      /^[\w-]+\/[\w.-]+$/.test(repo) &&
      !repo.includes("..") &&
      event.repository.id === repoId &&
      event.repository.owner.id === ownerId &&
      event.repository.full_name === repo &&
      rules.repoId === repoId &&
      settings.repoId === repoId &&
      e.GITHUB_RUN_ATTEMPT === "1" &&
      e.GITHUB_REF === `refs/heads/${event.repository.default_branch}` &&
      e.GITHUB_WORKFLOW_SHA === e.GITHUB_SHA,
  );
  const recovery =
    e.GITHUB_EVENT_NAME === "schedule" || e.GITHUB_EVENT_NAME === "workflow_dispatch";
  const target = Number(e.HEXYBOT_RECOVERY_PR);
  const manual = e.GITHUB_EVENT_NAME === "issue_comment";
  if (recovery) ok(recoveryTargets(repoId, rules, settings).includes(target));
  else if (manual)
    ok(
      event.action === "created" &&
        event.issue.pull_request &&
        event.sender.type === "User" &&
        event.sender.id === event.comment.user.id,
    );
  else
    ok(
      e.GITHUB_EVENT_NAME === "workflow_run" &&
        event.workflow_run.path === ".github/workflows/follow.yml" &&
        event.workflow_run.conclusion === "success" &&
        event.workflow_run.pull_requests.length === 1,
    );
  const pr = recovery
    ? target
    : manual
      ? event.issue.number
      : event.workflow_run.pull_requests[0].number;
  ok(positiveId(pr) && Array.isArray(rules.tracked) && rules.tracked.includes(pr));
  const api = new Rest(readToken, fetch);
  const root = `/repos/${repo}`;
  const pull = object((await api.json(`${root}/pulls/${pr}`)).data);
  if (recovery && pull.state === "closed") return "Already closed";
  const head = object(pull.head).sha,
    base = object(pull.base).sha;
  ok(typeof head === "string" && typeof base === "string" && base === e.GITHUB_SHA);
  const find = async () => {
    const page = await api.json(`${root}/issues/${pr}/comments?per_page=100`);
    ok(!page.next);
    return pendingTakeover(page.data, head, base);
  };
  const comment = await find();
  if (!comment || (manual && comment !== event.comment.id)) return "No active request";
  const active = async () => ok((await find()) === comment);
  const result = await takeover({
    scope,
    pr,
    comment,
    readToken,
    orgToken,
    memberToken: e.HEXYBOT_MEMBER_READ_TOKEN,
    disabled,
    active,
    rules,
    merge: settings.merge === true,
    inlineFeedback: settings.inlineFeedback === true,
    sync: settings.sync === true,
    requestReviewers: settings.requestReviewers,
    refresh: settings.refresh === true,
    write: async () => readToken,
    repair:
      settings.repair === true
        ? async (task, authorize, goal, refresh) => {
            const p = policy(JSON.parse(e.HEXYBOT_DRAFT_POLICY ?? ""));
            const key = e.HEXYBOT_DRAFT_MODEL_KEY;
            ok(
              (!refresh || (p.paths.length === task.paths.length && !p.repairBaseline)) &&
                p.enabled &&
                p.repo === repo &&
                p.repoId === repoId &&
                p.mode === "approval" &&
                p.owners.includes(task.actor) &&
                p.paths.every((path) => task.paths.includes(path)) &&
                typeof task.ref === "string" &&
                key &&
                !p.draftReviewers &&
                !p.draftWorkers &&
                p.routes.draft.secret === "HEXYBOT_MODEL_KEY",
            );
            execFileSync("docker", ["pull", p.image], {
              env: { PATH: e.PATH },
              stdio: "ignore",
              timeout: 120000,
            });
            const report = await draft({
              repo,
              token: readToken,
              base: refresh ? task.base : task.head,
              taskId: digest([task.key, p.revision, goal]).slice(0, 32),
              parent: refresh ? undefined : { branch: task.ref, pr, takeover: active },
              paths: p.paths,
              check: p.check,
              repairBaseline: p.repairBaseline,
              revisions: p.revisions,
              explore: p.explore,
              buildRepair: p.buildRepair,
              contextPaths: p.contextPaths,
              image: p.image,
              goal,
              signal: AbortSignal.timeout(480000),
              authorize,
              engine: chat(p.routes.draft, key),
            });
            return report.url;
          }
        : undefined,
  });
  if (
    result.step === "merged" &&
    result.deploy &&
    result.sha &&
    settings.release?.enabled === true
  ) {
    const config = settings.release;
    const sha = result.sha;
    const write = async () => {
      await active();
      const access = await authority(scope, orgToken, disabled);
      ok(access.deploy && access.revision === result.revision);
      return readToken;
    };
    return await release({
      repo,
      id: repoId,
      sha,
      token: readToken,
      write,
      enabled: true,
      checks: config.checks,
      workflow: config.workflow,
      path: config.path,
    });
  }
  return result.url ? `${result.step} · ${result.url}` : result.step;
}
try {
  const step = await run();
  appendFileSync(process.env.GITHUB_STEP_SUMMARY ?? "", `HexyBot takeover · ${step}\n`);
} catch {
  console.error(
    "Takeover stopped. Check live PR state, grants, checks and any existing writes before retrying.",
  );
  process.exitCode = 1;
}
