import assert from "node:assert/strict";
import test from "node:test";
import { planDelivery } from "../src/sources/plan.ts";

const policy = [{ root: "src/", checks: ["ui", "relaunch"] }];
const files = [
  { path: "src/AccountCard.tsx", content: "function renderAvatar() { return 'small'; }" },
  { path: "src/Options.tsx", content: "AccountCard" },
  { path: "src/AccountCard.test.tsx", content: "AccountCard renders avatar" },
  { path: "other/Avatar.ts", content: "avatar" },
  { path: "src/secrets/token.ts", content: "avatar" },
  { path: "src/.env", content: "avatar" },
];
test("read-only proposal ranks matching code and tests only under enrolled roots", () => {
  const result = planDelivery("Fix missing account avatar", policy, files);
  assert.equal(result.mode, "proposal");
  assert.equal(result.targets[0]?.path, "src/AccountCard.tsx");
  assert.equal(result.tests[0]?.path, "src/AccountCard.test.tsx");
  assert.deepEqual(result.checks, ["ui", "relaunch"]);
  assert.doesNotMatch(JSON.stringify(result), /other\/|token|small|\.env/);
  assert.deepEqual(result.suggestedTests, []);
  assert.deepEqual(planDelivery("avatar", policy, files.slice(0, 2)).suggestedTests, [
    "src/AccountCard.test.tsx",
  ]);
});
test("unmatched, duplicate, protected and oversized inputs cannot authorize an edit", () => {
  assert.deepEqual(planDelivery("unrelated", policy, files).targets, []);
  assert.throws(() => planDelivery("avatar", [{ root: "../", checks: ["x"] }], files));
  assert.throws(() => planDelivery("avatar", [{ root: "src/", checks: ["node test.js"] }], files));
  assert.throws(() => planDelivery("avatar", policy, [...files, ...files]));
  const result = planDelivery("avatar", policy, [
    { path: "src/Avatar.tsx", content: "a".repeat(50000) },
  ]);
  assert.equal(result.targets[0]?.size, "oversize");
  assert.equal(result.mode, "proposal");
});

test("related callers and tests are found even when reports do not name their modules", () => {
  const p = planDelivery("avatar", policy, [
    { path: "src/View.ts", content: "export const avatar=1;" },
    { path: "src/Screen.ts", content: 'import {other} from "./View";' },
    { path: "src/Screen.test.ts", content: 'import "./Screen";' },
    { path: "src/else/Screen.test.ts", content: 'import "./Missing";' },
    { path: "src/No.test.ts", content: 'import "../other/View";' },
  ]);
  assert.deepEqual(
    p.related.map((f) => f.path),
    ["src/Screen.ts", "src/Screen.test.ts"],
  );
});

test("an adjacent test is related even without a static import", () => {
  const result = planDelivery("avatar", policy, [
    { path: "src/View.ts", content: "avatar" },
    { path: "src/View.spec.ts", content: "render()" },
  ]);
  assert.deepEqual(result.related, [{ path: "src/View.spec.ts", via: "src/View.ts", test: true }]);
});
