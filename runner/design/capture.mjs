import assert from "node:assert/strict";
import { mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { relative, resolve, sep } from "node:path";
import { inspect } from "../browser.mjs";

const require = createRequire(import.meta.url);

export async function capture(config, baseDir, headDir, output, source) {
  const { root, entry, width, height, steps } = config;
  assert(typeof root === "string" && typeof entry === "string");
  assert(Number.isInteger(width) && Number.isInteger(height));
  assert(Array.isArray(steps));
  const roots = await Promise.all(
    [baseDir, headDir].map(async (directory) => {
      const checkout = await realpath(directory);
      const path = await realpath(resolve(checkout, root));
      const local = relative(checkout, path);
      assert(local !== ".." && !local.startsWith(`..${sep}`));
      return path;
    }),
  );
  const options = {
    entry,
    width,
    height,
    steps,
    explore: 0,
    strictAssets: true,
    countConsoleErrors: true,
    axePath: require.resolve("axe-core/axe.min.js"),
  };
  const { png: beforePng, ...before } = await inspect({ ...options, root: roots[0] });
  const {
    png: afterPng,
    diffPng,
    ...after
  } = await inspect({
    ...options,
    root: roots[1],
    golden: beforePng,
    visualDiff: true,
  });
  const report = {
    version: 1,
    source,
    width,
    height,
    before,
    after,
    changedPixels: after.changedPixels,
  };
  await mkdir(output);
  await Promise.all([
    writeFile(resolve(output, "before.png"), beforePng),
    writeFile(resolve(output, "after.png"), afterPng),
    writeFile(resolve(output, "diff.png"), diffPng),
    writeFile(resolve(output, "report.json"), JSON.stringify(report, null, 2)),
  ]);
  return report;
}

if (process.argv[1] === import.meta.filename) {
  try {
    const [config, base, head, output] = process.argv.slice(2);
    process.env.HEXYBOT_PLAYWRIGHT = require.resolve("playwright");
    const report = await capture(JSON.parse(await readFile(config, "utf8")), base, head, output, {
      base: process.env.DESIGN_BASE,
      head: process.env.DESIGN_EXPECTED_HEAD,
      run: Number(process.env.GITHUB_RUN_ID),
      attempt: Number(process.env.GITHUB_RUN_ATTEMPT),
    });
    await writeFile(process.env.GITHUB_OUTPUT, `report=${JSON.stringify(report)}\n`, { flag: "a" });
  } catch {
    console.error(
      "Design evidence capture failed. Check the scenario, fixture paths and browser setup.",
    );
    process.exitCode = 1;
  }
}
