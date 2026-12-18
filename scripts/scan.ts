import { appendFileSync } from "node:fs";
import { object, requireValue as ok, Rest } from "../src/github/rest.ts";
import { scan } from "../src/maintenance/scan.ts";

const {
  GITHUB_REPOSITORY: repo,
  GH_TOKEN: token,
  GITHUB_STEP_SUMMARY: summary,
  HEXYBOT_SCAN_THRESHOLD: threshold = "report",
} = process.env;
ok(repo && token && summary);
const api = new Rest(token, fetch);
const branch = object((await api.json(`/repos/${repo}`)).data).default_branch;
ok(typeof branch === "string" && process.env.GITHUB_REF === `refs/heads/${branch}`);
const ref = async () =>
  object((await api.json(`/repos/${repo}/commits/${encodeURIComponent(branch)}`)).data).sha;
const sha = await ref();
ok(typeof sha === "string");
const report = await scan(repo, branch, sha, token);
ok((await ref()) === sha);
const levels = ["critical", "high", "medium", "low"];
ok(threshold === "report" || levels.includes(threshold));
const failed =
  report.coverage !== "current" ||
  report.alerts.some(
    (a) => levels.includes(a.severity) && levels.indexOf(a.severity) <= levels.indexOf(threshold),
  );
appendFileSync(
  summary,
  `### HexyBot scanning · ${report.coverage}\n\n[Open the restricted report](https://github.com/${repo}/security/code-scanning) for \`${sha.slice(0, 12)}\`.\n`,
);
if (threshold !== "report" && failed) process.exitCode = 1;
