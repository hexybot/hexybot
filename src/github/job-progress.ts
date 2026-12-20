import { type Activity, jobPicture, scenes } from "../job-art.ts";
import { issueComments } from "./issue-comments.ts";
import { object, requireValue as ok, positiveId, Rest, sameName } from "./rest.ts";

type Job = "review" | "triage" | "draft";
type Update = Activity | "finished" | "stopped";
const labels: Record<Update, string> = {
  review: "Reviewing changes",
  triage: "Triaging the issue",
  baseline: "Checking the base revision",
  generating: "Implementing the change",
  revising: "Revising the change",
  verifying: "Checking the change",
  reviewing: "Reviewing the candidate",
  publishing: "Preparing the draft PR",
  finished: "run finished",
  stopped: "run stopped",
};

const completionGuidance = {
  draft: "Maintainers can find the draft in the run summary and check required CI before merging.",
  review: "PR authors can check the review for findings and gaps in coverage.",
  triage: "The issue owner can check the recommendation and respond on this issue.",
};

// One mutable progress note per kind. This is never a review or an approval receipt.
// The workflows serialize writers for the same target. Re-read ownership on every edit.
export function jobProgress(
  kind: Job,
  number: number,
  token: () => Promise<string>,
  env: NodeJS.ProcessEnv = process.env,
  request: typeof fetch = fetch,
) {
  let attemptedCreation = false;
  const job = { review: "Review", draft: "Draft", triage: "Triage" }[kind];
  const repo = env.GITHUB_REPOSITORY;
  const run = Number(env.GITHUB_RUN_ID),
    attempt = Number(env.GITHUB_RUN_ATTEMPT);
  const bot = Number(env.HEXYBOT_BOT_ID),
    app = Number(env.HEXYBOT_APP_ID);
  return async (stage: Update, authorize: () => Promise<void>, revision?: string) => {
    if (
      env.HEXYBOT_PROGRESS !== "true" ||
      !repo ||
      !/^[a-z\d-]+\/(?!\.{1,2}$)[\w.-]+$/i.test(repo) ||
      ![number, run, attempt, bot, app].every(positiveId)
    )
      return;
    try {
      const path = `/repos/${repo}/issues`;
      const target = path + "/" + number;
      const key = `<!-- hexybot-progress:${kind}:`;
      const end = stage === "finished" || stage === "stopped";
      const client = new Rest(await token(), request);
      const data = await issueComments(client, target, app, AbortSignal.timeout(5000));
      const found = data.filter((c) => {
        if (typeof c.body !== "string" || !c.body.startsWith(key)) return false;
        const author = object(c.user);
        if (author.type !== "Bot") return false;
        const via = c.performed_via_github_app && object(c.performed_via_github_app).id;
        if (author.id !== bot && via !== app) return false;
        ok(author.id === bot && via === app);
        return true;
      });
      ok(found.length <= 1);
      const note = found[0];
      if (note) {
        ok(positiveId(note.id) && sameName(note.issue_url, "https://api.github.com" + target));
        const match = /^(\d+):(\d+):(active|closed) -->\n/.exec(
          String(note.body).slice(key.length),
        );
        ok(match);
        const previous = Number(match[1]),
          retry = Number(match[2]);
        ok(positiveId(previous) && positiveId(retry));
        if (previous > run || (previous === run && retry > attempt)) return;
        const same = previous === run && retry === attempt;
        if ((end && !same) || (same && match[3] === "closed")) return;
      } else if (end || attemptedCreation || data.length >= 99) return; // Leave room for the actual result.
      const marker = `${key}${run}:${attempt}:${end ? "closed" : "active"} -->`;
      const link = `[Workflow run](https://github.com/${repo}/actions/runs/${run}/attempts/${attempt})`;
      const art = end || env.HEXYBOT_MOTION === "false" ? "" : jobPicture(scenes[stage]);
      const commit =
        revision && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(revision)
          ? ` · \`${revision.slice(0, 12)}\``
          : "";
      const title = end ? `${job} ${labels[stage]}` : labels[stage];
      const handoff =
        stage === "finished"
          ? completionGuidance[kind]
          : stage === "stopped"
            ? "Check the workflow run and any existing results before retrying."
            : "";
      const body = [marker, art, `**HexyBot · ${title}**${commit} · ${link}`, handoff]
        .filter(Boolean)
        .join("\n\n");
      if (note?.body === body) return;
      // Freshness can be the reason the job stopped. A terminal update can
      // only replace the active App note for this exact run and attempt.
      if (!end) await authorize();
      if (!note) attemptedCreation = true;
      await client.json(
        note ? path + "/comments/" + note.id : target + "/comments",
        { body },
        AbortSignal.timeout(5000),
        note ? "PATCH" : "POST",
      );
    } catch {
      // Do not retry ambiguous writes, echo response data or interrupt the actual task.
      console.warn("HexyBot could not update the optional progress comment.");
    }
  };
}
