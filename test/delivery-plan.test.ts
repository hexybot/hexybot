import assert from "node:assert/strict";
import test from "node:test";
import { planDelivery, selectBlobs } from "../src/sources/plan.ts";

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

test("an over-budget blob is omitted without consuming space for later files", () => {
  const row = (i: number, bytes: number) =>
    `100644 blob ${"a".repeat(40)} ${bytes}\tsrc/file${i}.ts\0`;
  const limit = 256 * 1024;
  const listing =
    Array.from({ length: 255 }, (_, i) => row(i, limit)).join("") +
    row(255, limit - 1) +
    row(256, 2) +
    row(257, 1) +
    row(258, limit + 1);
  const { selected, omitted } = selectBlobs(listing, policy);
  assert.equal(selected.length, 257);
  assert.equal(selected.at(-1)?.path, "src/file257.ts");
  assert.equal(omitted, 2);
  assert.equal(
    selected.reduce((sum, file) => sum + file.bytes, 0),
    64 * 1024 * 1024,
  );
  const many = selectBlobs(Array.from({ length: 10002 }, (_, i) => row(i, 1)).join(""), policy);
  assert.equal(many.selected.length, 10000);
  assert.equal(many.omitted, 2);
});

test("selection recognizes full Git SHA-256 blob IDs and ignores abbreviated IDs", () => {
  const sha = "b".repeat(64);
  const listing = [sha, sha.slice(0, 42)]
    .map((id, i) => `100644 blob ${id} 12\tsrc/item${i}.ts\0`)
    .join("");
  assert.deepEqual(selectBlobs(listing, policy).selected, [
    { path: "src/item0.ts", sha, bytes: 12 },
  ]);
});
