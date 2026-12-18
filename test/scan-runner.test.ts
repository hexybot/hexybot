import assert from "node:assert/strict";
import { test } from "node:test";

test("SARIF gates reject failed scans and distinguish the approved alert from unrelated defects", async () => {
  const path = "../runner/scan.mjs";
  const { classify } = await import(path);
  const config = { tool: "fixture", rule: "unsafe-api", paths: ["lib/api.py"] };
  const result = {
    ruleId: "unsafe-api",
    locations: [{ physicalLocation: { artifactLocation: { uri: "lib/api.py" } } }],
  };
  const report = (results: unknown[], success = true) => ({
    version: "2.1.0",
    runs: [
      {
        tool: { driver: { name: "fixture" } },
        invocations: [{ executionSuccessful: success }],
        results,
      },
    ],
  });
  assert.equal(classify(report([result]), config), 42);
  assert.equal(classify(report([]), config), 0);
  assert.equal(classify(report([{ ...result, ruleId: "new" }]), config), 1);
  assert.throws(() => classify(report([], false), config));
  assert.throws(() => classify({ runs: [] }, config));
  assert.throws(() => classify(report([]), { ...config, tool: "other" }));
});
