import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { requireValue as ok } from "../src/github/rest.ts";
import { areaFor, planDelivery, trustedAreas } from "../src/sources/plan.ts";

const [repo, commit, policy, report] = process.argv.slice(2);
ok(repo && commit && /^[a-f0-9]{40}$/.test(commit) && policy && report);
const areas = trustedAreas(JSON.parse(readFileSync(policy, "utf8")));
const git = (args: string[], input = "") =>
  execFileSync("git", ["--no-lazy-fetch", "--no-replace-objects", "-C", repo, ...args], {
    input,
    maxBuffer: 72 * 1024 * 1024,
    stdio: ["pipe", "pipe", "pipe"],
  });
const selected = [];
let total = 0,
  omitted = 0;
for (const item of git(["ls-tree", "-rlz", commit]).toString().split("\0")) {
  const match = /^100(?:644|755) blob ([0-9a-f]{40}) +(\d+)\t(.+)$/.exec(item);
  if (!match?.[3] || !areaFor(match[3], areas)) continue;
  const bytes = Number(match[2]);
  if (bytes > 256 * 1024) {
    omitted++;
    continue;
  }
  total += bytes;
  ok(total <= 64 * 1024 * 1024 && selected.length < 10000);
  selected.push({ path: match[3], sha: match[1], bytes });
}
const data = git(["cat-file", "--batch"], selected.map((f) => `${f.sha}\n`).join(""));
let pos = 0;
const files = selected.map(({ path, sha, bytes }) => {
  const end = data.indexOf(10, pos);
  ok(end >= pos && data.toString("utf8", pos, end) === `${sha} blob ${bytes}`);
  pos = end + 1;
  const content = data.toString("utf8", pos, pos + bytes);
  pos += bytes;
  ok(data[pos++] === 10);
  return { path, content };
});
ok(pos === data.length);
console.log(
  JSON.stringify(
    {
      commit,
      scanned: files.length,
      omitted,
      ...planDelivery(readFileSync(report, "utf8"), areas, files),
    },
    null,
    2,
  ),
);
