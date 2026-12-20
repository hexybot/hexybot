import assert from "node:assert/strict";
import { test } from "node:test";
import { policy } from "../src/automation/policy.ts";
import { catalog, selectReview } from "../src/profiles.ts";
import { route } from "../src/review.ts";

const base = route("command-code");
const deep = { provider: "openai", model: "gpt-5-mini", secret: "HEXYBOT_MODEL_KEY_DEEP" };
test("one exact command selects one allowlisted provider, model and key", () => {
  const choices = catalog(base, { deep });
  assert.equal(selectReview("/hexybot review", choices).secret, "HEXYBOT_MODEL_KEY");
  assert.deepEqual(selectReview("@hexybot review deep", choices), { ...deep, profile: "deep" });
  for (const command of [
    "/hexybot review missing",
    "/hexybot review constructor",
    "/hexybot review deep\n",
    "@hexybot review DEEP",
    "/hexybot review deep extra",
    "/hexybot review secrets.KEY",
  ])
    assert.throws(() => selectReview(command, choices));
});
test("credentials cannot be pointed at unrelated secrets or shared between providers", () => {
  for (const entry of [
    { ...deep, secret: "GITHUB_TOKEN" },
    { ...deep, secret: "HEXYBOT_MODEL_KEY" },
    { ...deep, secret: "HEXYBOT_MODEL_KEY_X\n" },
    { ...deep, endpoint: "other" },
    { ...deep, provider: "custom" },
  ])
    assert.throws(() => catalog(base, { deep: entry }));
  assert.throws(() => catalog(base, { default: deep }));
});
test("installation assigns trusted profiles to workflow stages", () => {
  const cfg = {
    repo: "a/b",
    repoId: 1,
    installation: 2,
    owners: [4],
    mode: "triage",
    maxCalls: 3,
    enabled: true,
    profiles: { deep },
    routes: { draft: "deep" },
  };
  const p = policy(cfg);
  assert.equal(p.routes.draft.secret, deep.secret);
  assert.equal(p.routes.triage.provider, "command-code");
  assert.throws(() => policy({ ...cfg, routes: { draft: "other" } }));
  assert.throws(() => policy({ ...cfg, routes: { arbitrary: "deep" } }));
});

test("human review commands accept both bot spellings and prefixes", () => {
  const choices = catalog(base, { deep });
  for (const prefix of ["/hexbot", "@hexbot", "/hexybot", "@hexybot"]) {
    assert.equal(selectReview(prefix + " review deep", choices).profile, "deep");
    assert.equal(selectReview(prefix + " handle", choices).profile, "default");
    assert.throws(() => selectReview(prefix + " handle extra", choices));
  }
});
