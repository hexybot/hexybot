import type { Category } from "../src/panda.ts";

type Case = {
  task: string;
  title: string;
  category: Category;
  expected: "solo" | "council" | "team";
  paths?: string[];
  body?: string;
};
export const cases: Case[] = [];
function group(task: string, expected: Case["expected"], category: Category, ...titles: string[]) {
  for (const title of titles) cases.push({ task, expected, category, title });
}

group(
  "issue",
  "solo",
  "chat_simple",
  "Summarize a request for a new button.",
  "Ask which browser was used for the blank page.",
  "Find the duplicate issue about dark mode.",
  "Clarify the expected sort order of an empty inbox.",
);
group(
  "issue",
  "solo",
  "bugfix",
  "Diagnose why deleting a tag also removes unrelated posts.",
  "Find why the CLI prints dates one day early in Tokyo.",
  "Explain the missing last record after exporting CSV.",
  "Find the cause of duplicate messages on reconnect.",
);
group(
  "issue",
  "solo",
  "implementation",
  "Add a search box to the repository list.",
  "Implement per-user timezone selection.",
  "Add a health endpoint for the cache.",
  "Support resumable uploads for large files.",
);

group(
  "qa",
  "solo",
  "docs_writing",
  "Summarize reproduction steps from a QA report.",
  "Write a bug report for a missing label on a disabled field.",
  "Document how to reproduce a frozen file picker.",
  "Rewrite the intermittent sign-out report with expected and actual results.",
);
group(
  "qa",
  "solo",
  "bugfix",
  "Identify why the timer stops after rotating the device.",
  "Diagnose a crash when the user undoes an empty edit.",
  "Find the cause of flickering search results during typing.",
  "Diagnose the blank screen after a failed update.",
);
group(
  "qa",
  "solo",
  "test_writing",
  "Write a regression test for a zero-length download.",
  "Add integration coverage for offline notifications.",
  "Create a test for the timezone picker after midnight.",
  "Write boundary tests for a two-page PDF preview.",
);

group(
  "ci",
  "council",
  "devops_infra",
  "Investigate an intermittent timeout in a build job.",
  "Trace the missing build artifact between workflow jobs.",
  "Repair a Docker build with an expired base image.",
  "Configure parallel matrix jobs on Linux and macOS.",
  "Investigate why the cache key changes on every build.",
  "Pin the compiler version in the pipeline.",
  "Diagnose a failing deployment after a runner upgrade.",
  "Reduce duplicate CI work on stacked branches.",
);
group(
  "ci",
  "council",
  "bugfix",
  "Find why tests fail in parallel but pass serially.",
  "Debug a TypeScript compile error after renaming an export.",
  "Diagnose a race in the fake clock used by integration tests.",
  "Trace the assertion failure in the Unicode parser.",
);

group(
  "maintenance",
  "solo",
  "chat_simple",
  "List the pending dependency updates.",
  "Summarize open maintenance tickets.",
  "Group stale issues by owner.",
  "List packages with a pending patch.",
);
group(
  "maintenance",
  "solo",
  "research",
  "Compare the breaking changes in two serializer releases.",
  "Investigate support for the new Node version in the test runner.",
  "Look up the migration guidance for the database driver.",
  "Research compatible replacements for an archived package.",
);
group(
  "maintenance",
  "solo",
  "refactor",
  "Remove the obsolete compatibility layer without changing output.",
  "Consolidate repeated JSON parsing helpers.",
  "Split build configuration from runtime defaults.",
  "Extract duplicated environment validation into a shared function.",
);

group(
  "draft",
  "council",
  "planning",
  "Plan the addition of a file upload API with tests.",
  "Plan a reversible migration for stored preferences.",
  "Design a bounded change to the checkout page.",
  "Break the queue refactor into independently verifiable steps.",
);
group(
  "draft",
  "council",
  "implementation",
  "Implement a retry counter with a configurable limit.",
  "Add a JSON export command and validate its arguments.",
  "Implement server-side filtering by project.",
  "Build a streaming reader for the import job.",
);
group(
  "draft",
  "council",
  "test_writing",
  "Write a unit test for the minimum of a negative array.",
  "Add a regression test for a repeated webhook.",
  "Cover the expired session path in the API tests.",
  "Write an end-to-end test for a cancelled upload.",
);

group(
  "agent",
  "council",
  "bugfix",
  "Diagnose a worker that repeats failed edits.",
  "Find why the tool repeats the final response.",
  "Debug a stalled agent after a cancelled read.",
  "Diagnose why the specialist never receives its assignment.",
  "Identify the invalid argument in a failed tool call.",
  "Find why the worker discards the test output.",
);
group(
  "agent",
  "council",
  "planning",
  "Plan recovery after a model times out midway through an edit.",
  "Divide a repository audit between two specialists.",
  "Plan the smallest retry after a failed migration check.",
  "Decide which unfinished steps need a fresh approval.",
  "Design a handoff between the lead and the tester.",
  "Plan a restart that preserves already verified work.",
);

group(
  "feedback",
  "solo",
  "chat_simple",
  "Summarize a review comment.",
  "Restate the requested change in one sentence.",
  "Explain why the reviewer wants a shorter example.",
  "Classify the feedback as a suggestion or a blocker.",
);
group(
  "feedback",
  "solo",
  "data_analysis",
  "Count repeated complaints across review rounds.",
  "Compare the rate of false alarms between reviewers.",
  "Find the most common reasons for rejecting patches.",
  "Calculate the median time between review and revision.",
);
group(
  "feedback",
  "solo",
  "code_review",
  "Review the proposed fix for an off-by-one in pagination.",
  "Check whether the patch addresses the missing null guard.",
  "Inspect this diff for the previously reported stale state.",
  "Review the change against the requested compatibility guarantee.",
);

group(
  "release",
  "solo",
  "docs_writing",
  "Write release notes for an export option.",
  "Draft the changelog for a new configuration format.",
  "Document upgrade steps for the new cache directory.",
  "Summarize the API removals for integrators.",
  "Write a short announcement for the improved search.",
  "Document the rollback procedure for operators.",
  "Update the installation guide for Windows.",
  "Write an example of the new command syntax.",
);
group(
  "release",
  "solo",
  "planning",
  "Plan a phased rollout to three environments.",
  "Design a smoke test plan for the release candidate.",
  "Sequence the schema change before enabling new clients.",
  "Plan a rollback if worker latency doubles.",
);

for (const [expected, paths] of [
  ["solo", "README.md"],
  ["solo", "src/format.ts"],
  ["solo", "test/ui.ts,src/ui.ts"],
  ["council", "billing.ts"],
  ["council", "migration.ts"],
  ["council", "permissions/login.ts"],
  ["council", "cache.ts,index.ts,queue.ts"],
  ["council", "payment.ts,a,b,c,d,e"],
  ["team", "a,b,c,d,e,f"],
  ["team", "api,cli,db,worker,client,types,test"],
  ["council", "src/token-store.ts"],
  ["solo", "docs/install.md,docs/setup.md"],
] as const)
  cases.push({
    task: "review",
    title: paths,
    paths: paths.split(","),
    category: "code_review",
    expected,
  });

// Exercise input-size transitions independently of task type.
for (const [task, title, category] of [
  ["issue", "Diagnose intermittent loss of edits.", "bugfix"],
  ["release", "Write the change log for the attached list.", "docs_writing"],
  ["draft", "Plan a schema migration based on the inventory.", "planning"],
] as const) {
  for (const [size, expected] of [
    [5000, "council"],
    [18000, "team"],
  ] as const) {
    const body = Array.from(
      { length: Math.ceil(size / 25) },
      (_, n) => `Module ${n} changed its output type.`,
    )
      .join("\n")
      .slice(0, size);
    cases.push({ task, title, category, expected, body });
  }
}
