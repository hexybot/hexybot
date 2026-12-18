import assert from "node:assert/strict";
import { test } from "node:test";
import { checkMarkdown } from "../scripts/check-docs.ts";

const files = new Set(["README.md", "assets/logo.png"]);
test("resolves parent links, images and fragments relative to each document", () => {
  const valid =
    '[Home](../README.md#examples) <img src="../assets/logo.png"> [Web](https://example.org)';
  assert.deepEqual(checkMarkdown("docs/index.md", valid, files), []);
  assert.equal(checkMarkdown("README.md", "![logo](missing.png)", files).length, 1);
});
test("validates JSON and unclosed examples while ignoring code links", () => {
  const json = '```json\n{"link":"[a](b)"}\n```';
  assert.deepEqual(checkMarkdown("README.md", json, files), []);
  assert.equal(checkMarkdown("README.md", "```json\n{\n```", files).length, 1);
  assert.equal(checkMarkdown("README.md", "```text", files).length, 1);
});
