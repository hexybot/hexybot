import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { shaPattern } from "../src/drafts/tree.ts";
import { requireValue as ok } from "../src/github/rest.ts";
import { planDelivery, selectBlobs, trustedAreas } from "../src/sources/plan.ts";

const [repo, commit, policy, report] = process.argv.slice(2);
ok(repo && commit && shaPattern.test(commit) && policy && report);
const areas = trustedAreas(JSON.parse(readFileSync(policy, "utf8")));
const git = (args: string[], input = "") =>
  execFileSync("git", ["--no-lazy-fetch", "--no-replace-objects", "-C", repo, ...args], {
    input,
    maxBuffer: 72 * 1024 * 1024,
    stdio: ["pipe", "pipe", "pipe"],
  });
ok(
  git(["rev-parse", "--verify", `${commit}^{commit}`])
    .toString()
    .trim() === commit,
);
const { selected, omitted } = selectBlobs(git(["ls-tree", "-rlz", commit]).toString(), areas);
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
