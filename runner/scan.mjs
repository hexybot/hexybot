// Keep both the scanner and its policy outside the candidate checkout.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
export function classify(report, { tool, rule, paths }) {
  assert(tool && rule && Array.isArray(paths) && paths.length);
  assert(report.version === "2.1.0" && Array.isArray(report.runs) && report.runs.length);
  let found = false;
  for (const run of report.runs) {
    assert(run.tool.driver.name === tool && Array.isArray(run.results));
    if (run.invocations !== undefined)
      assert(
        Array.isArray(run.invocations) &&
          run.invocations.length &&
          run.invocations.every((inv) => inv.executionSuccessful === true),
      );
    for (const result of run.results) {
      if (
        result.ruleId !== rule ||
        !result.locations?.some((location) =>
          paths.includes(location.physicalLocation?.artifactLocation?.uri),
        )
      )
        return 1;
      found = true;
    }
  }
  return found ? 42 : 0;
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const config = JSON.parse(readFileSync(process.argv[2], "utf8"));
    const [command, ...args] = config.command;
    assert(command.startsWith("/") && !command.startsWith("/workspace/"));
    const run = spawnSync(command, args, {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 90000,
      maxBuffer: 16 * 1024 * 1024,
    });
    assert(!run.error && run.status === 0);
    process.exitCode = classify(JSON.parse(run.stdout), config);
  } catch {
    console.error("Invalid scanner run");
    process.exitCode = 3;
  }
}
