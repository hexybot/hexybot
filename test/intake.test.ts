import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { parse } from "yaml";
import { confirmedBug, intake } from "../src/intake.ts";

const bug = {
  title: "[Bug]   Rounding fails for zero",
  body: "### Smallest reproduction\n\nRun minutes with zero seconds\n\n### Expected and actual behavior\n\nExpected zero but received one minute",
};
const rule = {
  signature: "received one minute",
  path: "scripts/minutes.ts",
  blob: "a".repeat(40),
  goal: "Restore zero rounding",
};
test("the required fields in each GitHub issue form are enough for intake", () => {
  for (const [name, label] of Object.entries({ bug: "bug", feature: "enhancement" })) {
    const path = new URL(`../.github/ISSUE_TEMPLATE/${name}.yml`, import.meta.url);
    const form = parse(readFileSync(path, "utf8"));
    assert.deepEqual(form.labels, [label]);
    const answers = [];
    for (const field of form.body) {
      if (!field.validations?.required) continue;
      answers.push(`### ${field.attributes.label}\n\n${field.attributes.placeholder ?? ""}`);
    }
    const title = "Review of staged changes";
    const issue = { title: form.title + title, body: answers.join("\n\n") };
    assert.deepEqual(intake(issue), { title: form.title + title, label, clarify: false });
  }
});

test("tidy public submissions without granting authority to labels or issue text", () => {
  assert.deepEqual(intake(bug), {
    title: "[Bug] Rounding fails for zero",
    label: "bug",
    clarify: false,
  });
  assert.equal(
    intake({ ...bug, title: "[Bug] Add support for monthly billing" }).label,
    "enhancement",
  );
  assert.equal(intake({ ...bug, body: "broken" }).clarify, true);
  assert.equal(
    intake({
      title: "[Feature] Add JSON output",
      body: "### What are you trying to get done?\nExport runner estimates for automation\n### What would success look like?\nPrint minutes as JSON when requested",
    }).clarify,
    false,
  );
  assert.equal(intake({ title: "Unknown", body: null }).label, "question");
});
test("auto repair needs both a recognized report and pinned bad source", () => {
  assert.equal(confirmedBug(bug, rule, rule.blob), rule.goal);
  assert.equal(confirmedBug(bug, rule, "b".repeat(40)), undefined);
  assert.equal(
    confirmedBug({ ...bug, title: "[Feature] Add JSON output" }, rule, rule.blob),
    undefined,
  );
  assert.equal(
    confirmedBug({ ...bug, body: `${bug.body} Please add a new option` }, rule, rule.blob),
    undefined,
  );
});
test("a trusted reproducer can replace a known bad blob but never an empty probe", () => {
  const { signature, path, goal } = rule;
  assert.equal(
    confirmedBug(bug, { signature, path, goal, probe: ["node", "trusted.js"] }, rule.blob),
    goal,
  );
  assert.throws(() => confirmedBug(bug, { signature, path, goal, probe: [] }, rule.blob));
});

test("staging commands in a bug reproduction do not ask for a feature description", () => {
  const body = bug.body.replace("Run minutes", "Run git add . then run minutes");
  assert.deepEqual(intake({ ...bug, body }), intake(bug));
  assert.equal(intake({ ...bug, body: `${body} Please add CSV export.` }).label, "enhancement");
  assert.equal(
    confirmedBug({ ...bug, body: `${body} Add a new option` }, rule, rule.blob),
    undefined,
  );
});

test("intake asks for just the first missing detail", async () => {
  const { intakeQuestion } = await import("../src/intake.ts");
  const question = intakeQuestion({ ...bug, body: bug.body.split("### Expected")[0] ?? "" });
  assert.match(question ?? "", /^> \[!IMPORTANT\]\n> .*expect/i);
  assert.doesNotMatch(question ?? "", /reproduc/i);
  assert.equal(intakeQuestion(bug), undefined);
});
test("a git add command in a reproduction is not a feature request", () => {
  assert.equal(intake({ ...bug, body: `${bug.body}\nRun git add file` }).label, "bug");
  assert.equal(
    intake({ ...bug, body: `${bug.body}\nRun git add file and add a new option` }).label,
    "enhancement",
  );
});

test("a reported click on Add item is not a request to add a feature", () => {
  for (const step of ["Click Add item", "Click on Add item", "Tap on “Add item”"]) {
    const body = bug.body.replace("Run minutes with zero seconds", step + " and Checkout");
    assert.equal(confirmedBug({ ...bug, body }, rule, rule.blob), rule.goal);
    assert.equal(
      confirmedBug({ ...bug, body: body + " Please add CSV export." }, rule, rule.blob),
      undefined,
    );
  }
});

test("a detailed free-form issue does not get a generic request to repeat itself", async () => {
  const { intakeQuestion } = await import("../src/intake.ts");
  const title = "Explain how runner minutes are rounded";
  const report = {
    title,
    body: "Outcome: document rounding per job. Verify with two 15-second jobs.",
  };
  assert.equal(intakeQuestion(report), undefined);
  assert.equal(confirmedBug(report, rule, rule.blob), undefined);
  assert.equal(
    intakeQuestion({ title, body: "Which<!-- hint --> jobs run?<!-- hidden" }),
    undefined,
  );
  for (const body of [
    null,
    "",
    "help",
    "_No response_",
    "<!-- form hint goes here -->",
    "help<!-- unclosed form hint",
    "<!-- hint -->".repeat(20) + "help",
    "<!-- hint -->_No response_<!-- template -->",
  ])
    assert.match(intakeQuestion({ title, body }) ?? "", /example/i);
  assert.equal(
    intakeQuestion({
      title: "[Feature] Compare runner estimates",
      body: "## What are you trying to get done?\nCompare old and new estimates.\n\n## What would success look like?\nShow the difference in minutes.",
    }),
    undefined,
  );
  assert.ok(intakeQuestion({ ...bug, body: bug.body.replaceAll("### ", "## ") }));
});

test("free-form intake counts the answer below the heading and ignores template comments", async () => {
  const { intakeQuestion } = await import("../src/intake.ts");
  const title = "Explain how job totals work";
  const ask = (body: string) => intakeQuestion({ title, body });
  for (const body of [
    "### Additional details",
    "<!-- Describe the problem here -->",
    "<!-- No closing marker at EOF",
    "  ## Question details\r\n\r\n<!-- Describe the problem here -->\r\n_No response_",
    "# More information\nHelp<!-- Still typing",
    "### Question details\n\n## Environment and versions",
    "12345<!-- editor hint -->6789",
  ])
    assert.match(ask(body) ?? "", /example/i, body);
  assert.equal(
    ask("### Question details\nHow are seconds rounded?<!-- unfinished hint"),
    undefined,
  );
  assert.equal(ask("## Question\n#153 gives zero minutes for two jobs."), undefined);
});
