import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

test("read-only Action gates on live PR metadata and renders only escaped recipe findings", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "recipe-action-"));
  t.after(() => rmSync(dir, { force: true, recursive: true }));
  const file = join(dir, "event.json"),
    summary = join(dir, "summary.md"),
    mock = join(dir, "api.mjs");
  const repo = { id: 7, full_name: "org/demo", default_branch: "main" };
  const sha = "a".repeat(40);
  const pr = {
    number: 8,
    title: "Fix",
    state: "open",
    commits: 1,
    head: { sha },
    base: { ref: "main", repo },
    draft: false,
    labels: [],
  };
  writeFileSync(file, JSON.stringify({ repository: repo, number: 8, pull_request: pr }));
  writeFileSync(
    mock,
    `globalThis.fetch=async(url,init)=>{
 if(init.method!=="GET"||init.redirect!=="error")throw Error();
 const {pathname,searchParams}=new URL(url);
 const pr=${JSON.stringify(pr)};
 if(pathname.endsWith("/pulls/8"))return Response.json(pr);
 if(pathname.endsWith("/commits"))return Response.json([{sha:pr.head.sha,commit:{message:process.env.MESSAGE}}]);
 if(pathname.endsWith("/pulls"))return Response.json(searchParams.get("state")==="closed"?[{...pr,state:"closed",title:"fix: <img> [run](https://example.com) @everyone",merged_at:new Date().toISOString()}]:[]);
 if(pathname==="/repos/org/demo")return Response.json(pr.base.repo);
 throw Error();
 };`,
  );
  const run = (phase: string, name: string, message = "ok", id = 7) =>
    spawnSync(
      process.execPath,
      ["--import", mock, process.env.TEST_DIST ? "dist/action/index.js" : "src/action.ts"],
      {
        encoding: "utf8",
        env: {
          INPUT_PHASE: phase,
          GITHUB_EVENT_NAME: name,
          GITHUB_EVENT_PATH: file,
          GITHUB_STEP_SUMMARY: summary,
          GITHUB_REPOSITORY: "org/demo",
          GITHUB_REPOSITORY_ID: String(id),
          "INPUT_GITHUB-TOKEN": "synthetic",
          MESSAGE: message,
          HEXYBOT_RECIPES: JSON.stringify({ repo: "org/demo", repoId: 7, recipes: ["release"] }),
        },
      },
    );
  assert.equal(run("wip", "pull_request").status, 0);
  assert.equal(run("wip", "pull_request", "WIP").status, 1);
  assert.equal(run("wip", "issue_comment").status, 1);
  assert.equal(run("recipes", "schedule", "ok", 42).status, 1);
  assert.equal(run("recipes", "pull_request").status, 1);
  assert.equal(run("recipes", "schedule").status, 0);
  const text = readFileSync(summary, "utf8");
  assert.match(text, /Fixes/);
  assert.doesNotMatch(text, /<img>|\]\(https:|@everyone|synthetic/);
});
