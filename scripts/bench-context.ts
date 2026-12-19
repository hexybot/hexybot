import assert from "node:assert/strict";
import { snapshot } from "../src/core.ts";
import { analyze, buildRepositoryMap, restoreRepositoryMap } from "../src/quality/index.ts";

const scope = { repository: "fixture/bench", tree: "a".repeat(40), policy: "b".repeat(64) };
const runs = [];
for (const fileCount of [5, 30]) {
  const files = Array.from({ length: fileCount }, (_, index) => ({
    path: `src/feature-${index}.ts`,
    patch:
      "@@ -1,25 +1,25 @@\n" +
      Array.from(
        { length: 25 },
        (_, line) => `-export const flag${line} = 0;\n+export const flag${line} = ${line + 1};`,
      ).join("\n"),
  }));
  const paths = files.flatMap(({ path }) => [path, path.replace(/\.ts$/, ".test.ts")]);
  const coldStart = performance.now();
  const cache = buildRepositoryMap(scope, paths);
  const buildMs = performance.now() - coldStart;
  let fullMs = 0;
  let compactMs = 0;
  let lookupMs = 0;
  let fullBytes = 0;
  let compactBytes = 0;
  let retainedLines = 0;
  let missedLines = 0;
  let lookupBytes = 0;
  const iterations = 10;
  for (let index = 0; index < iterations; index++) {
    let start = performance.now();
    fullBytes = Buffer.byteLength(JSON.stringify(snapshot(files).files));
    fullMs += performance.now() - start;
    start = performance.now();
    const result = await analyze(files);
    compactMs += performance.now() - start;
    compactBytes = result.context.bytes;
    retainedLines = result.context.selected;
    missedLines = result.coverage.contextOmittedLines;
    start = performance.now();
    const restored = restoreRepositoryMap(scope, cache.checksum, cache.contents);
    const requested = files[index % files.length]?.path.replace(/\.ts$/, ".test.ts");
    const related = restored?.paths.find((path) => path === requested);
    assert.equal(related, requested);
    lookupBytes = Buffer.byteLength(JSON.stringify(related));
    lookupMs += performance.now() - start;
  }
  const paged = await analyze(files, undefined, undefined, true);
  const pages = [paged.context, ...(paged.continuations ?? [])];
  assert.equal(paged.coverage.contextOmittedLines, 0);
  assert.equal(paged.coverage.scannedLines, fileCount * 25);
  runs.push({
    paged: {
      pages: pages.length,
      retainedLines: pages.reduce((n, p) => n + p.selected, 0),
      missedLines: paged.coverage.contextOmittedLines,
    },
    fileCount,
    iterations,
    uncompressed: { bytes: fullBytes, meanMs: fullMs / iterations },
    compact: { bytes: compactBytes, meanMs: compactMs / iterations, retainedLines, missedLines },
    pathMap: {
      cacheBytes: Buffer.byteLength(cache.contents),
      buildMs,
      meanRestoreAndLookupMs: lookupMs / iterations,
      relatedPathBytes: lookupBytes,
      relatedPathsFound: iterations,
    },
  });
}
console.log(JSON.stringify(runs, null, 2));
