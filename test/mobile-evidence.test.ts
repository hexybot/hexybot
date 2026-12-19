import assert from "node:assert/strict";
import { test } from "node:test";
import { classifyReplay } from "../runner/mobile/evidence.ts";

test("classifies repeatable findings, flaky runs and infrastructure failures", () => {
  const absent = { captured: true, passed: false, missing: true };
  const passed = { captured: true, passed: true, missing: false };
  assert.equal(classifyReplay([absent, absent]), "reproduced");
  assert.equal(classifyReplay([passed, passed]), "not reproduced");
  assert.equal(classifyReplay([absent, passed]), "flaky");
  assert.equal(classifyReplay([absent, { ...absent, captured: false }]), "blocked");
  assert.equal(classifyReplay([absent, { ...absent, missing: false }]), "blocked");
  assert.equal(classifyReplay([absent]), "blocked");
});
