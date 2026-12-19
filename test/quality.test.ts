import assert from "node:assert/strict";
import { test } from "node:test";
import { analyze, buildRepositoryMap, restoreRepositoryMap } from "../src/quality/index.ts";

const file = { path: "src/example.ts", patch: "@@ -0,0 +1 @@\n+if (count = 0) run();\n" };

test("reports grounded diagnostics and stable coverage", async () => {
  const result = await analyze([file, { path: "image.png" }]);
  assert.equal(result.findings[0]?.rule, "assignment-in-condition");
  assert.equal(result.coverage.complete, false);
  assert.deepEqual(result, await analyze([{ path: "image.png" }, file]));
});

test("validates imported evidence and anchors SARIF to changed lines", async () => {
  const finding = {
    path: file.path,
    line: 1,
    severity: "low",
    title: "Assignment",
    evidence: "fabricated",
    suggestion: "Compare the value.",
  };
  await assert.rejects(analyze([file], { findings: [finding] }), /evidence/i);
  const region = { startLine: 1 };
  const sarif = {
    version: "2.1.0",
    runs: [
      {
        results: [
          {
            message: { text: "Check assignment" },
            locations: [
              {
                physicalLocation: {
                  artifactLocation: { uri: file.path },
                  region,
                },
              },
            ],
          },
        ],
      },
    ],
  };
  const result = await analyze([file], sarif);
  assert.equal(
    result.findings.find((item) => item.source === "sarif")?.evidence,
    "if (count = 0) run();",
  );
  region.startLine = 2;
  await assert.rejects(analyze([file], sarif), /changed line/i);
});

test("bounds context without counting omitted lines as covered", async () => {
  const body = Array.from({ length: 240 }, (_, index) => `+// ${"x".repeat(60)}${index}`).join(
    "\n",
  );
  const result = await analyze([{ path: "large.ts", patch: `@@ -0,0 +1,240 @@\n${body}` }]);
  assert.equal(result.context.bytes, Buffer.byteLength(JSON.stringify(result.context.chunks)));
  assert.ok(result.context.bytes <= result.context.budget);
  assert.ok(
    result.context.chunks.every((chunk) => Buffer.byteLength(JSON.stringify(chunk)) <= 2048),
  );
  assert.ok(result.coverage.contextOmittedLines > 0);
});

test("restores only an externally pinned map for the exact scope", () => {
  const scope = { repository: "local/example", tree: "a".repeat(40), policy: "b".repeat(64) };
  const { contents, checksum } = buildRepositoryMap(scope, ["src/example.ts"]);
  assert.deepEqual(restoreRepositoryMap(scope, checksum, contents)?.paths, ["src/example.ts"]);
  assert.equal(
    restoreRepositoryMap({ ...scope, tree: "c".repeat(40) }, checksum, contents),
    undefined,
  );
  assert.equal(restoreRepositoryMap(scope, checksum, `${contents} `), undefined);
});

test("local scanner reports retain rule identity and distinguish off-diff and failed runs", async () => {
  const result = (startLine: number) => ({
    ruleId: "org.assignment",
    message: { text: "Review the assignment" },
    locations: [
      {
        physicalLocation: {
          artifactLocation: { uri: file.path, uriBaseId: "%SRCROOT%" },
          region: { startLine },
        },
      },
    ],
  });
  const run = {
    tool: { driver: { name: "Semgrep OSS" } },
    results: [result(2), result(1)],
    invocations: [{ executionSuccessful: true }],
  };
  const report = await analyze([file], { version: "2.1.0", runs: [run] }, process.cwd());
  assert.equal(report.findings.find((item) => item.source === "sarif")?.rule, "org.assignment");
  assert.deepEqual(report.scanners, [
    { tool: "Semgrep OSS", status: "complete", offDiff: 1, omitted: 0 },
  ]);
  const failed = await analyze(
    [file],
    {
      version: "2.1.0",
      runs: [{ ...run, invocations: [{ executionSuccessful: false }], results: [] }],
    },
    process.cwd(),
  );
  assert.equal(failed.scanners?.[0]?.status, "failed");
  assert.equal(failed.coverage.complete, false);
});

test("explicit scanner failure cannot produce empty successful diagnostics in the strict path", async () => {
  await assert.rejects(
    analyze([file], {
      version: "2.1.0",
      runs: [{ invocations: [{ executionSuccessful: false }], results: [] }],
    }),
    /scanner did not complete/i,
  );
});
