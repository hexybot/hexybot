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
    ruleId: "org:assignment",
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
    results: [
      result(2),
      result(1),
      result(1),
      { ...result(1), locations: [] },
      { ...result(1), locations: [...result(1).locations, ...result(2).locations] },
    ],
    invocations: [{ executionSuccessful: true }],
  };
  const report = await analyze([file], { version: "2.1.0", runs: [run] }, process.cwd());
  assert.equal(report.findings.find((item) => item.source === "sarif")?.rule, "org:assignment");
  assert.deepEqual(report.scanners, [
    { tool: "Semgrep OSS", status: "partial", offDiff: 1, omitted: 2, duplicates: 1 },
  ]);
  const failed = await analyze(
    [file],
    {
      version: "2.1.0",
      runs: [{ ...run, invocations: [{ executionSuccessful: false }] }],
    },
    process.cwd(),
  );
  assert.equal(failed.scanners?.[0]?.status, "failed");
  assert.equal(failed.coverage.complete, false);
  assert.equal(
    failed.findings.some((item) => item.source === "sarif"),
    false,
  );
  assert.equal(report.findings.find((item) => item.source === "sarif")?.tool, "Semgrep OSS");
  assert.equal(report.findings.filter((item) => item.source === "sarif").length, 1);
  const oddFile = { ...file, path: "src/check#one?.ts" };
  const oddResult = result(1);
  oddResult.locations[0]!.physicalLocation.artifactLocation.uri = "src/check%23one%3F.ts";
  const encoded = await analyze(
    [oddFile],
    { version: "2.1.0", runs: [{ ...run, results: [oddResult] }] },
    process.cwd(),
  );
  assert.equal(encoded.findings.find((item) => item.source === "sarif")?.path, oddFile.path);
  await assert.rejects(
    analyze(
      [file],
      { version: "2.1.0", runs: [{ ...run, invocations: [{ executionSuccessful: "false" }] }] },
      process.cwd(),
    ),
    /invalid SARIF invocation/i,
  );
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

test("strict SARIF still accepts missing invocation status", async () => {
  const report = await analyze([file], {
    version: "2.1.0",
    runs: [{ invocations: [{}], results: [] }],
  });
  assert.equal(report.findings[0]?.source, "deterministic");
});

test("paged analysis retains each eligible line once across bounded pages", async () => {
  const files = Array.from({ length: 30 }, (_, i) => ({
    path: `src/feature-${i}.ts`,
    patch:
      "@@ -0,0 +1,25 @@\n" +
      Array.from({ length: 25 }, (_, n) => `+export const flag${n} = ${i};`).join("\n"),
  }));
  const normal = await analyze(files);
  const result = await analyze(files, undefined, undefined, true);
  assert.ok(normal.coverage.contextOmittedLines > 0);
  const pages = [result.context, ...(result.continuations ?? [])];
  assert.ok(pages.length > 1);
  const keys = new Set<string>();
  for (const page of pages) {
    assert.equal(page.bytes, Buffer.byteLength(JSON.stringify(page.chunks)));
    assert.ok(page.bytes <= 8192);
    for (const chunk of page.chunks) {
      assert.ok(Buffer.byteLength(JSON.stringify(chunk)) <= 2048);
      for (const [line] of chunk.rows) keys.add(`${chunk.path}:${line}`);
    }
  }
  assert.equal(keys.size, 750);
  assert.equal(
    pages.reduce((n, page) => n + page.selected, 0),
    750,
  );
  assert.equal(result.coverage.contextOmittedLines, 0);
  assert.equal(result.coverage.complete, true);
  assert.equal(result.fingerprint, normal.fingerprint);
  const oversized = await analyze(
    [{ path: "a.ts", patch: "@@ -0,0 +1,2 @@\n+" + "x".repeat(2100) + "\n+ok" }],
    undefined,
    undefined,
    true,
  );
  assert.equal(oversized.coverage.complete, false);
  assert.equal(oversized.coverage.contextOmittedLines, 1);
  assert.equal(oversized.context.selected, 1);
});
