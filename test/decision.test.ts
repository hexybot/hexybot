import assert from "node:assert/strict";
import test from "node:test";
import { snapshot } from "../src/core.ts";
import { dispatch, routes } from "../src/router.ts";
import { setup } from "../src/teams.ts";

const config = {
  provider: "command-code",
  planner: "default",
  maxCalls: 5,
  jev: true,
  profiles: {
    edge: {
      provider: "command-code",
      model: "deepseek/deepseek-v4-flash",
      secret: "HEXYBOT_MODEL_KEY",
    },
    expert: { provider: "openai", model: "expert", secret: "HEXYBOT_MODEL_KEY_DEEP" },
  },
  scenarios: {
    solo: { kind: "solo", members: ["default"] },
    repeat: { kind: "council", members: ["default", "edge"] },
    diverse: { kind: "council", members: ["default", "expert"] },
    split: { kind: "team", members: ["expert", "default"] },
  },
};
const patch = (path: string) =>
  snapshot([{ path, patch: "@@ -0,0 +1 @@\n+export const hello = true;" }]);
test("auto skips planning on routine input and independently checks sensitive changes", async () => {
  for (const [mode, file, scenario, calls] of [
    ["auto", "README.md", "solo", 1],
    ["auto", "payments.ts", "diverse", 2],
    ["economy", "payments.ts", "solo", 1],
    ["maximum", "a.ts", "split", 3],
    ["team", "a.ts", "split", 3],
    ["council", "a.ts", "diverse", 2],
  ] as const) {
    let count = 0;
    const r = await dispatch(config, mode, patch(file), () => async (system) => {
      count++;
      return system.includes('assignments":')
        ? '{"assignments":["tests"]}'
        : system.includes('{"note":')
          ? '{"note":"check"}'
          : '{"findings":[]}';
    });
    assert.equal(r.scenario, scenario);
    assert.equal(count, calls);
    assert.equal(r.calls, calls);
  }
});
test("explicit modes never downgrade or exceed the ceiling", () => {
  assert.throws(() => routes({ ...config, maxCalls: 2 }, "team"));
  assert.throws(() => routes(config, "council", (p) => p.profile === "default"));
  const r = setup({
    HEXYBOT_COUNCIL: '["default","expert"]',
    HEXYBOT_REVIEW_PROFILES: JSON.stringify(config.profiles),
    HEXYBOT_ORCHESTRATION: JSON.stringify({
      routers: {
        smart: { mode: "auto", choices: ["default", "council"], maxCalls: 2, planner: "default" },
      },
      routes: { review: "smart" },
    }),
  }).resolve("review");
  assert.equal(r.calls, 2);
});
test("cards enforce task scope and size before any provider and rank economy by declared cost", async () => {
  const raw = {
    ...config,
    scenarios: { ...config.scenarios, second: { kind: "solo", members: ["expert"] } },
    cards: { default: { cost: 20 }, expert: { cost: 5, tasks: ["review"], maxBytes: 1500 } },
  };
  const r = await dispatch(raw, "economy", patch("a.ts"), () => async () => '{"findings":[]}');
  assert.equal(r.scenario, "second");
  const a = await dispatch(
    raw,
    "economy",
    { task: "release", input: { title: "hello", body: "data" } },
    () => async () => '{"summary":"done"}',
  );
  assert.equal(a.scenario, "solo");
  assert.throws(() => routes({ ...raw, cards: { expert: { cost: -1 } } }, "auto"));
});
test("a planner may fall back only to the declared eligible solo on malformed JSON", async () => {
  let n = 0;
  const r = await dispatch(
    { ...config, jev: false, recovery: "solo" },
    "balanced",
    patch("a.ts"),
    () => async () => (++n === 1 ? "invalid" : '{"findings":[]}'),
  );
  assert.equal(r.scenario, "solo");
  assert.equal(n, 2);
  assert.throws(() => routes({ ...config, recovery: "split" }, "balanced"));
});
test("only transient planner failures can recover, never credentials", async () => {
  const { TransientRequestError } = await import("../src/transient.ts");
  for (const temporary of [true, false]) {
    let n = 0;
    const work = dispatch(
      { ...config, jev: false, recovery: "solo" },
      "balanced",
      patch("a.ts"),
      () => async () => {
        if (++n === 1) throw temporary ? new TransientRequestError("busy") : new Error("auth");
        return '{"findings":[]}';
      },
    );
    if (temporary) assert.equal((await work).scenario, "solo");
    else await assert.rejects(work, /auth/);
    assert.equal(n, temporary ? 2 : 1);
  }
});
test("Jev pauses on exhaustion per router without reading a credential and reports recovery", async () => {
  const { breaker } = await import("../src/health.ts");
  const events: string[] = [];
  const dir = await import("node:fs");
  const root = dir.mkdtempSync((await import("node:os")).tmpdir() + "/hexy-health-");
  try {
    const state = (scope: string) => breaker(root, scope, (m) => events.push(m));
    state("one").fail(1000);
    assert.equal(state("one").blocked(1500), true);
    assert.equal(state("two").blocked(1500), false);
    assert.equal(state("one").blocked(300999), true);
    assert.equal(state("one").blocked(301000), false);
    assert.equal(dir.readdirSync(root).length, 1);
    assert.equal(state("one").blocked(1000000), false);
    state("one").success();
    state("one").success();
    assert.equal(events.length, 2);
    assert.ok(!JSON.stringify(dir.readdirSync(root)).includes("one"));
  } finally {
    dir.rmSync(root, { recursive: true, force: true });
  }
});
test("offline routing replay covers all advisory tasks with no credentials", async () => {
  const { execFileSync } = await import("node:child_process");
  const report = JSON.parse(
    execFileSync(process.execPath, ["scripts/bench-router.ts"], { encoding: "utf8", env: {} }),
  );
  assert.equal(report.cases, 114);
  assert.equal(Object.keys(report.tasks).length, 9);
  assert.equal(report.panda, undefined);
  assert.equal(report.providerCalls, 0);
  assert.equal(report.misses, 0);
});
test("trusted role briefs reach workers only and shadow scoring spends no calls", async () => {
  const raw = { ...config, jev: false, cards: { default: { role: "compatibility" } } };
  let count = 0;
  const r = await dispatch(raw, "balanced", patch("a.ts"), () => async (system) => {
    if (++count === 1) {
      assert.ok(!system.includes("backward compatibility"));
      return '{"scenario":"solo"}';
    }
    assert.match(system, /backward compatibility/);
    return '{"findings":[]}';
  });
  assert.equal(count, 2);
  assert.equal(r.shadow?.recommended, "solo");
  assert.throws(() => routes({ ...raw, cards: { default: { role: "unapproved" } } }, "auto"));
});
