import assert from "node:assert/strict";
import { test } from "node:test";
import { safeUpdate } from "../scripts/dependabot-policy.ts";

const rule = { devDependencies: { "@types/node": "24.19.5", biome: "2.6.11" } };
test("allows only exact stable patch updates with all lockfiles accounted for", () => {
  const source = ["package.json", "bun.lock", "package-lock.json", "pnpm-lock.yaml"];
  const safe = { ...rule, devDependencies: { ...rule.devDependencies, "@types/node": "24.19.6" } };
  assert.equal(safeUpdate(rule, safe, source), true);
  for (const version of ["26.6.12", "24.20.0", "^24.19.6", "24.19.6-beta.1", "24.18.0"])
    assert.equal(
      safeUpdate(
        rule,
        { devDependencies: { ...rule.devDependencies, "@types/node": version } },
        source,
      ),
      false,
    );
  for (const files of [
    source.slice(1),
    source.slice(0, -1),
    [...source, ".github/workflows/checks.yml"],
  ])
    assert.equal(safeUpdate(rule, safe, files), false);
  assert.equal(safeUpdate(rule, { ...safe, scripts: { postinstall: "arbitrary" } }, source), false);
});
