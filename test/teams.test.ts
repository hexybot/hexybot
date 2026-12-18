import assert from "node:assert/strict";
import { test } from "node:test";
import { setup, teamEngine } from "../src/teams.ts";

const env = {
  HEXYBOT_REVIEW_PROFILES: JSON.stringify({
    edge: { provider: "openai", model: "mock", secret: "HEXYBOT_MODEL_KEY_FAST" },
  }),
  HEXYBOT_COUNCIL: '["default","edge"]',
  HEXYBOT_ORCHESTRATION: JSON.stringify({
    teams: { squad: { lead: "default", workers: ["edge"] } },
    routes: { handle: "squad", review: "council", draft: "squad" },
  }),
};
test("trusted routes and explicit selections have bounded costs", () => {
  const s = setup(env);
  assert.equal(s.resolve("handle").mode, "team");
  assert.equal(s.resolve("review").mode, "council");
  assert.equal(s.resolve("review", "edge").mode, "solo");
  assert.equal(s.resolve("review", "default").mode, "solo");
  assert.equal(s.resolve("draft").calls, 3);
  assert.equal(setup({}).resolve("review").calls, 1);
  for (const bad of [
    { routes: { draft: "council" } },
    { teams: { default: { lead: "default", workers: ["edge"] } } },
    { teams: { x: { lead: "default", workers: ["edge", "edge"] } } },
    { routes: { review: "typo" } },
    { routes: { random: "edge" } },
  ])
    assert.throws(() => setup({ ...env, HEXYBOT_ORCHESTRATION: JSON.stringify(bad) }));
});
test("lead assigns, isolated worker reports and only lead emits final answer", async () => {
  const plan = setup(env).resolve("draft");
  const seen: string[] = [];
  const run = teamEngine(plan.members, (m) => async (_system, data) => {
    seen.push(m.profile);
    if (seen.length === 1) return '{"assignments":["Inspect the boundary"]}';
    if (m.profile === "edge") {
      assert.match(data, /Inspect the boundary/);
      return '{"note":"Check zero inputs"}';
    }
    assert.match(data, /Check zero inputs/);
    return "final";
  });
  assert.equal(await run("system", "[]", new AbortController().signal), "final");
  assert.deepEqual(seen, ["default", "edge", "default"]);
});
test("missing worker key, malformed delegation and secret-looking notes stop the team", async () => {
  const plan = setup(env).resolve("review", "squad");
  let count = 0;
  assert.throws(() =>
    teamEngine(plan.members, (m) => {
      if (m.profile === "edge") throw new Error();
      return async () => {
        count++;
        return "";
      };
    }),
  );
  assert.equal(count, 0);
  for (const bad of [
    '{"assignments":[]}',
    '{"assignments":["x","y"]}',
    '{"assignments":["token=abcdefg"]}',
  ]) {
    const run = teamEngine(plan.members, () => async () => bad);
    await assert.rejects(run("system", "[]", new AbortController().signal));
  }
});
