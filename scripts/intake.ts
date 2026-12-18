import { appendFileSync, readFileSync } from "node:fs";
import { object, requireValue as ok, positiveId, Rest } from "../src/github/rest.ts";
import { confirmedBug, intake } from "../src/intake.ts";

const env = process.env;
const event = JSON.parse(readFileSync(env.GITHUB_EVENT_PATH ?? "", "utf8"));
const repo = env.GITHUB_REPOSITORY;
const n = event.issue.number;
ok(
  env.GITHUB_EVENT_NAME === "issues" &&
    ["opened", "edited"].includes(event.action) &&
    event.repository.full_name === repo &&
    positiveId(n) &&
    !event.issue.pull_request &&
    event.issue.user.type === "User" &&
    env.GH_TOKEN,
);
const path = `/repos/${repo}/issues/${n}`;
const api = new Rest(env.GH_TOKEN, fetch);
const issue = object((await api.json(path)).data);
ok(
  issue.id === event.issue.id &&
    issue.state === "open" &&
    issue.title === event.issue.title &&
    issue.body === event.issue.body,
);
const result = intake(event.issue);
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
const labels = event.issue.labels.map((l: { name: string }) => l.name);
if (
  !labels.includes(result.label) &&
  !labels.some((name: string) => ["enhancement", "bug", "question"].includes(name))
)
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
    const ask =
      result.label === "bug"
        ? "Please include the smallest reproduction, expected result and actual behavior."
        : "Please describe your use case and one concrete example of success.";
    await write("POST", "/comments", {
      body: `${ask} An owner can approve a scoped draft once the request is clear.\n\n${marker}`,
    });
  }
}
if (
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
      /^[a-f0-9]{40}$/.test(env.GITHUB_SHA ?? ""),
  );
  const file = object(
    (await api.json(`/repos/${repo}/contents/${rule.path}?ref=${env.GITHUB_SHA}`)).data,
  );
  if (
    file.type === "file" &&
    typeof file.sha === "string" &&
    confirmedBug(event.issue, rule, file.sha)
  )
    appendFileSync(env.GITHUB_OUTPUT ?? "", "repair=true\n");
}
