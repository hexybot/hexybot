import { appendFileSync, readFileSync } from "node:fs";
import { parseTrustedSpecBotsEnv, signedSpec } from "../src/automation/spec-handoff.ts";
import { issueTypes, labels } from "../src/github/ownership.ts";
import { object, requireValue as ok, positiveId, Rest } from "../src/github/rest.ts";
import { confirmedBug, intake, intakeQuestion } from "../src/intake.ts";

const env = process.env;
const event = JSON.parse(readFileSync(env.GITHUB_EVENT_PATH ?? "", "utf8"));
const repo = env.GITHUB_REPOSITORY;
const n = event.issue.number;
const author = event.issue.user;
ok(
  env.GITHUB_EVENT_NAME === "issues" &&
    ["opened", "edited"].includes(event.action) &&
    event.repository.full_name === repo &&
    positiveId(n) &&
    !event.issue.pull_request &&
    positiveId(author.id) &&
    (author.type === "User" || (author.type === "Bot" && env.HEXYBOT_TRUSTED_SPEC_BOTS)) &&
    env.GH_TOKEN,
);
const path = `/repos/${repo}/issues/${n}`;
const api = new Rest(env.GH_TOKEN, fetch);
const issue = object((await api.json(path)).data);
ok(
  issue.id === event.issue.id &&
    issue.number === n &&
    !issue.pull_request &&
    object(issue.user).id === author.id &&
    object(issue.user).type === author.type &&
    issue.state === "open" &&
    issue.title === event.issue.title &&
    issue.body === event.issue.body,
);
let issueForIntake = event.issue;
if (author.type === "Bot") {
  const spec = signedSpec(issue, parseTrustedSpecBotsEnv(env.HEXYBOT_TRUSTED_SPEC_BOTS ?? ""));
  ok(spec && object(issue.user).login === author.login);
  issueForIntake = { ...event.issue, body: spec.visibleBody };
}
const result = intake(issueForIntake);
async function write(method: string, suffix: string, data?: object) {
  const response = await fetch(`https://api.github.com${path}${suffix}`, {
    method,
    headers: { Authorization: `Bearer ${env.GH_TOKEN}`, "Content-Type": "application/json" },
    body: JSON.stringify(data),
    redirect: "error",
    signal: AbortSignal.timeout(15000),
  });
  await response.body?.cancel();
  ok(response.ok);
}
// Preserve a maintainer's classification or removal between the event and this read.
if (![...labels(event.issue), ...labels(issue)].some((name) => issueTypes.includes(name)))
  await write("POST", "/labels", { labels: [result.label] });
if (result.title !== issue.title && env.HEXYBOT_TIDY_TITLES !== "false")
  await write("PATCH", "", { title: result.title });
const marker = "<!-- hexybot-intake-v1 -->";
if (result.clarify && event.action === "opened") {
  const comments = await api.json(`${path}/comments?per_page=100`);
  if (
    !comments.next &&
    Array.isArray(comments.data) &&
    !comments.data.some((c) => c.user?.login === "github-actions[bot]" && c.body?.endsWith(marker))
  ) {
    const ask = intakeQuestion(issueForIntake);
    ok(ask);
    await write("POST", "/comments", {
      body: `${ask}\n\nPlease update the issue so the details stay with the request.\n\n${marker}`,
    });
  }
}
if (
  author.type === "User" &&
  result.label === "bug" &&
  !result.clarify &&
  env.HEXYBOT_REPAIR &&
  env.HEXYBOT_AUTO_BUGS !== "false" &&
  event.action === "opened"
) {
  const rule = JSON.parse(env.HEXYBOT_REPAIR);
  ok(
    /^[\w./-]+$/.test(rule.path) &&
      !rule.path.includes("..") &&
      /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(env.GITHUB_SHA ?? ""),
  );
  const file = object(
    (await api.json(`/repos/${repo}/contents/${rule.path}?ref=${env.GITHUB_SHA}`)).data,
  );
  if (
    file.type === "file" &&
    typeof file.sha === "string" &&
    confirmedBug(issueForIntake, rule, file.sha)
  )
    appendFileSync(env.GITHUB_OUTPUT ?? "", "repair=true\n");
}
