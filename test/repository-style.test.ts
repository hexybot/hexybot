import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { issueText } from "../src/automation/issue-style.ts";
import { draftText } from "../src/drafts/presentation.ts";
import { draftFormat, isDraftMessage } from "../src/github/repository-style.ts";

const info = {
  base: "a".repeat(40),
  tree: "b".repeat(40),
  marker: "HexyBot draft for #4 (abc)",
  issueNumber: 4,
  issueTitle: "[Feature] Add estimates",
  checks: 2,
  changes: [{ verb: "Created" as const, path: "src/estimate.ts" }],
};
const commit = (message: string) => ({ commit: { message } });
const example = (title: string) => ({
  title,
  body: "### Test plan\n\nprivate text\n\n### Summary\n\n@everyone",
});
const fail = async () => assert.fail("unnecessary read");
test("local guidelines, templates and config win independently over examples", async () => {
  const files = new Map(
    ["CONTRIBUTING.md", ".github/pull_request_template.md"].map((path) => [
      path,
      readFileSync(path, "utf8"),
    ]),
  );
  files.set(
    "commitlint.config.cjs",
    "module.exports = { extends: ['@commitlint/config-conventional'] }",
  );
  const format = await draftFormat(files, fail, "feat");
  const out = draftText({ ...info, format });
  assert.equal(out.headline, "feat: add src/estimate.ts");
  assert.equal(out.title, "Add estimates");
  assert.match(
    out.body,
    /^# What changed\?\n\n.*Refs #4[\s\S]*## Verification[\s\S]*## Impact and rollback/,
  );
  assert.ok(out.body.endsWith("`HexyBot draft for #4 (abc)`\n\n</details>"));
  assert.doesNotMatch(out.body, /synthetic|<!--|Before and after/);
});

test("history fills just the missing fields and never supplies prose or scopes", async () => {
  const recent = async (kind: string) =>
    kind === "commit"
      ? [
          commit("fix(ui): stay open"),
          commit("docs: update guide"),
          commit("Merge pull request #45"),
        ]
      : [
          example("feat: test"),
          example("fix: missing"),
          { ...example("Other"), user: { type: "Bot" } },
        ];
  const format = await draftFormat(new Map(), recent, "feat");
  const out = draftText({ ...info, format });
  assert.equal(out.headline, "feat: add src/estimate.ts");
  assert.equal(out.title, "feat: add estimates");
  assert.match(out.body, /### Test plan[\s\S]*2 configured checks[\s\S]*### Summary[\s\S]*Created/);
  assert.doesNotMatch(out.body, /private|everyone|ui\)/);
  const preferred = await draftFormat(
    new Map([
      [
        "docs/PULL_REQUEST_TEMPLATE.md",
        "## Changes\n<!-- ## Test plan -->\n## Testing\n- [x] I approve\n## @org\n",
      ],
    ]),
    recent,
    "feat",
  );
  const pr = draftText({ ...info, format: preferred });
  assert.equal(pr.title, "feat: add estimates");
  assert.match(pr.body, /## Changes[\s\S]*## Testing/);
  assert.doesNotMatch(pr.body, /Test plan|approve|@org/);
});
test("mixed history and weak signals leave standard copy intact", async () => {
  const recent = async (kind: string) =>
    kind === "commit"
      ? [commit("fix: one"), commit("Another")]
      : [example("fix: one"), { title: "Another", body: "body" }];
  const format = await draftFormat(new Map(), recent, "feat");
  assert.equal(draftText({ ...info, format }).body, draftText(info).body);
  assert.equal(draftText({ ...info, format }).headline, "Add src/estimate.ts");
  assert.equal(draftText({ ...info, format }).title, "Add estimates");
  for (const msg of [
    info.marker,
    `Add src/estimate.ts\n\n${info.marker}`,
    `feat: add src/estimate.ts\n\n${info.marker}`,
  ])
    assert.equal(isDraftMessage(msg, info.marker), true);
  for (const msg of [
    `fake\n\n${info.marker}`,
    `Add x\nextra\n\n${info.marker}`,
    `${info.marker} edited`,
    `Add x\n\n${info.marker}\nmore`,
  ])
    assert.equal(isDraftMessage(msg, info.marker), false);
});
test("choose matching forms, keep operator input and omit instructions", async () => {
  const forms = new Map(
    ["feature", "bug"].map((kind) => [
      `.github/ISSUE_TEMPLATE/${kind}.yml`,
      readFileSync(`.github/ISSUE_TEMPLATE/${kind}.yml`, "utf8"),
    ]),
  );
  const input = { title: "Add estimates", body: "Allow estimates on a quote." };
  const issue = await issueText(input, forms, fail);
  assert.equal(issue.title, "[Feature] Add estimates");
  assert.match(
    issue.body,
    /^### What are you trying to get done\?\n\nAllow estimates on a quote\.[\s\S]*### What would success look like\?/,
  );
  assert.doesNotMatch(issue.body, /Describe|placeholder|Smallest reproduction/);
  const bug = await issueText(
    { title: "[Bug] Fix rounding", body: "## Steps\n\nReproduce." },
    forms,
    fail,
  );
  assert.deepEqual(bug, { title: "[Bug] Fix rounding", body: "## Steps\n\nReproduce." });
  const md = await issueText(
    input,
    new Map([
      [
        "ISSUE_TEMPLATE.md",
        "---\ntitle: '[Request] '\n---\n**Description**\n\n@org\n\n**Acceptance criteria**",
      ],
    ]),
    fail,
  );
  assert.equal(md.title, "[Request] Add estimates");
  assert.match(
    md.body,
    /^\*\*Description\*\*\n\nAllow estimates on a quote\.\n\n\*\*Acceptance criteria\*\*/,
  );
  const fromHistory = await issueText(input, new Map(), async () => [
    { title: "[Bug] Test", body: "## Description\nold" },
    { title: "[Feature] Test", body: "## Description\nold" },
    { ...example("X"), pull_request: {} },
  ]);
  assert.deepEqual(fromHistory, {
    title: "[Feature] Add estimates",
    body: "## Description\n\nAllow estimates on a quote.",
  });
  const fallback = await issueText(input, new Map(), async () => []);
  assert.deepEqual(fallback, { ...input, body: "## Summary\n\nAllow estimates on a quote." });
});

test("each title setting wins separately and checklist items never assert a result", async () => {
  const files = new Map([
    [
      ".github/hexybot-style.json",
      JSON.stringify({ commit: "plain", pull: "conventional", issue: "bracketed" }),
    ],
    ["AGENTS.md", "Use Conventional Commits. Use plain PR titles."],
    [
      ".github/PULL_REQUEST_TEMPLATE/feature.md",
      "**Summary**\n## Tests\n## Checklist\n- [x] Approved by @maintainer",
    ],
    [".github/PULL_REQUEST_TEMPLATE/bug.md", "## Problem\n## Solution"],
    ["ISSUE_TEMPLATE.md", "## Goal"],
  ]);
  const format = await draftFormat(files, fail, "feat");
  const out = draftText({ ...info, format });
  assert.equal(out.headline, "Add src/estimate.ts");
  assert.equal(out.title, "feat: add estimates");
  assert.match(out.body, /\*\*Summary\*\*[\s\S]*## Tests[\s\S]*## Checklist\n\n- \[ \] /);
  assert.doesNotMatch(out.body, /Approved|maintainer|\[x\]|## Solution/);
  assert.deepEqual(
    await issueText({ title: "Fix estimates", body: "Restore estimates." }, files, fail),
    { title: "[Bug] Fix estimates", body: "## Goal\n\nRestore estimates." },
  );
});

test("a template with a prescribed PR title and a heading guide come before history", async () => {
  const files = new Map([
    [
      "AGENTS.md",
      "Use Conventional Commits.\nIssue template\n### Description\n### Acceptance criteria\n",
    ],
    [
      ".github/PULL_REQUEST_TEMPLATE.md",
      "<!-- PR titles must use Conventional Commits. -->\n## Summary\n## Verification",
    ],
  ]);
  const format = await draftFormat(files, fail, "feat");
  assert.equal(draftText({ ...info, format }).title, "feat: add estimates");
  const issue = await issueText(
    { title: "Add estimates", body: "For quotes." },
    files,
    async () => [example("Example"), example("Another")],
  );
  assert.match(issue.body, /^### Description\n\nFor quotes.\n\n### Acceptance criteria/);
});

test("a target with many templates reads just its matching form and guidance with the reader", async () => {
  const { prerequisiteText } = await import("../src/automation/issue-style.ts");
  const { Rest } = await import("../src/github/rest.ts");
  const paths = [
    ...Array.from({ length: 15 }, (_, i) => `.github/ISSUE_TEMPLATE/form-${i}.md`),
    ".github/ISSUE_TEMPLATE/feature_request.md",
    "CONTRIBUTING.md",
  ];
  const tree = paths.map((path, i) => ({
    path,
    type: "blob",
    mode: "100644",
    size: 20,
    sha: i.toString(16).padStart(40, "0"),
  }));
  const reads: string[] = [];
  const api = new Rest("reader", async (url, init) => {
    assert.equal(new Headers(init?.headers).get("authorization"), "Bearer reader");
    const path = new URL(String(url)).pathname;
    reads.push(path);
    if (path.endsWith("/trees/main")) return Response.json({ truncated: false, tree });
    const row = tree.find(({ sha }) => path.endsWith(sha));
    assert.ok(row);
    const text = row.path === "CONTRIBUTING.md" ? "Use plain issue titles." : "## Goal";
    return Response.json({
      sha: row.sha,
      encoding: "base64",
      content: Buffer.from(text).toString("base64"),
    });
  });
  const issue = await prerequisiteText(
    { title: "Expose estimates", body: "Allow estimates on quotes." },
    "/repos/org/api",
    "main",
    api,
  );
  assert.equal(reads.length, 3);
  assert.equal(issue.body, "## Goal\n\nAllow estimates on quotes.");
});
test("follow the default type and keep separate summary and changes sections", async () => {
  const format = await draftFormat(
    new Map([
      [".github/pull_request_template.md", "## Summary\n## Changes\n## Testing"],
      [".github/hexybot-style.json", '{"commit":"conventional","pull":"plain"}'],
    ]),
    fail,
    "chore",
  );
  const out = draftText({ ...info, format, issueNumber: undefined, issueTitle: undefined });
  assert.match(out.body, /^## Summary\n\nAdd src\/estimate.ts\n\n## Changes\n\n- Created/);
});

test("drafts separate hook signals from passing checks and omit repository commands", async () => {
  const { hookTooling } = await import("../src/drafts/hooks.ts");
  const files = [
    ".husky/commit-msg",
    ".githooks/pre-push",
    "lefthook.yml",
    ".lintstagedrc.json",
    "docs/.pre-commit-config.yaml",
  ].map((path) => ({ path, mode: "100755" }));
  files.push({ path: ".commitlintrc", mode: "120000" });
  const tools = hookTooling(
    files,
    '{"lint-staged":{},"simple-git-hooks":{"pre-commit":"private command"}}',
  );
  assert.deepEqual(tools, ["Husky", "Lefthook", "lint-staged", "simple-git-hooks", "Git hooks"]);
  assert.deepEqual(
    hookTooling(files, "{"),
    tools.filter((t) => t !== "simple-git-hooks"),
  );
  const { body } = draftText({ ...info, hookTooling: tools });
  assert.match(body, /All 2 configured checks passed/);
  assert.match(body, /Detected Husky, Lefthook.*bypasses local Git hooks/);
  assert.doesNotMatch(body, /private command/);
  assert.doesNotMatch(draftText(info).body, /local Git hooks/);
});
