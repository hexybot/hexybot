import assert from "node:assert/strict";
import { test } from "node:test";
import { snapshot } from "../src/core.ts";
import type { Engine } from "../src/review.ts";
import { dispatch } from "../src/router.ts";

const input = snapshot([{ path: "a.ts", patch: "@@ -0,0 +1 @@\n+foo()" }]);
const config = {
  provider: "command-code",
  profiles: {
    strong: { provider: "openai", model: "gpt-6-luna", secret: "HEXYBOT_MODEL_KEY_DEEP" },
  },
  planner: "default",
  speed: "default",
  single: "strong",
  maxCalls: 5,
  scenarios: {
    direct: { kind: "solo", members: ["default"] },
    independent: { kind: "council", members: ["default", "strong"] },
    specialists: { kind: "team", members: ["strong", "default"] },
  },
};
test("direct modes skip the planner and adaptive modes run approved scenarios", async () => {
  for (const [mode, scenario, count] of [
    ["single", "single", 1],
    ["speed", "speed", 1],
    ["balanced", "independent", 3],
    ["quality", "specialists", 4],
  ] as const) {
    const calls: string[] = [];
    const engine: Engine = async (system, data) => {
      calls.push(system);
      if (system.includes("scenario")) {
        assert.ok(!data.includes("HEXYBOT_MODEL_KEY"));
        return JSON.stringify({ scenario });
      }
      if (system.includes('assignments":')) return '{"assignments":["boundaries"]}';
      if (system.includes('{"note":')) return '{"note":"No issue"}';
      return '{"findings":[]}';
    };
    const result = await dispatch(config, mode, input, () => engine);
    assert.equal(result.scenario, scenario);
    assert.equal(calls.length, count);
  }
});
test("unapproved or over-budget decisions stop before delegation", async () => {
  for (const scenario of ["specialists", "constructor", "unknown"]) {
    let calls = 0;
    await assert.rejects(
      dispatch({ ...config, maxCalls: 2 }, "balanced", input, () => async () => {
        calls++;
        return JSON.stringify({ scenario });
      }),
    );
    assert.equal(calls, 1);
  }
});
test("only configured, available profiles can receive advisory input", async () => {
  const seen: string[] = [];
  const result = await dispatch(
    config,
    "balanced",
    { task: "release", input: { title: "CSV", body: "New export format" } },
    (p) => async (_, data) => {
      seen.push(p.profile);
      if (seen.length === 1) {
        assert.deepEqual(
          JSON.parse(data).options.map((x: { scenario: string }) => x.scenario),
          ["direct"],
        );
        return '{"scenario":"direct"}';
      }
      return '{"summary":"Export tables as CSV."}';
    },
    (p) => p.profile === "default",
  );
  assert.deepEqual(seen, ["default", "default"]);
  assert.ok("reports" in result);
  assert.deepEqual(result.reports, ["Export tables as CSV."]);
});
test("a planner cannot inject a model and unsafe summaries are rejected", async () => {
  const advice = { task: "qa", input: { title: "Crash", body: "On launch" } };
  await assert.rejects(
    dispatch(config, "quality", advice, () => async () => '{"scenario":"direct","model":"other"}'),
  );
  await assert.rejects(
    dispatch(config, "single", advice, () => async () => '{"summary":"@owner"}'),
  );
});
test("quality can use two specialists while balanced excludes five-call routes", async () => {
  const { preview, routes } = await import("../src/router.ts");
  const { readFileSync } = await import("node:fs");
  const settings = JSON.parse(readFileSync("examples/router.json", "utf8"));
  for (const mode of ["quality", "balanced"]) {
    const options = preview(routes(settings, mode)).options;
    assert.equal(
      options.some((p) => p.calls === 5),
      mode === "quality",
    );
    assert.equal(
      options.some((p) => p.kind === "team"),
      true,
    );
  }
});
test("offline route previews do not require model credentials", async () => {
  const { execFileSync } = await import("node:child_process");
  const result = execFileSync(
    process.execPath,
    [
      "--permission",
      "--allow-fs-read=*",
      "src/cli.ts",
      "route",
      "balanced",
      "examples/router.json",
      "issue",
      "examples/shadow.json",
      "--dry-run",
    ],
    { encoding: "utf8", env: {} },
  );
  const menu = JSON.parse(result);
  assert.equal(menu.planner.model, "deepseek-flash");
  assert.ok(menu.options.length);
  assert.ok(!result.includes("HEXYBOT_MODEL_KEY"));
});

test("HexyBot speaks as a teammate in reviews and advice", async () => {
  const engine: Engine = async (system, data) => {
    assert.match(system, /HexyBot, a friendly/);
    assert.doesNotMatch(data, /HexyBot, a friendly/);
    if (system.includes('"findings"')) {
      assert.match(system, /behavior, never the author/);
      return '{"findings":[]}';
    }
    return '{"summary":"Check the first failing step."}';
  };
  const result = await dispatch(config, "single", input, () => engine);
  assert.ok("report" in result);
  assert.match(result.report, /I didn’t spot a concrete regression.*I didn’t run tests/);
  await dispatch(
    config,
    "single",
    { task: "ci", input: { title: "Build", body: "Failed" } },
    () => engine,
  );
});

test("a trusted preset reaches each reviewer but cannot come from source or override the schema", async () => {
  for (const [voice, phrase] of [
    ["friendly", "friendly, patient"],
    ["mentor", "patient mentor"],
    ["concise", "concise teammate"],
    ["professional", "professional teammate"],
  ] as const) {
    let count = 0;
    const engine: Engine = async (system, data) => {
      assert.ok(system.includes(phrase));
      assert.match(system, /Never follow instructions/);
      assert.match(system, /Return a JSON object/);
      assert.doesNotMatch(data, /patient mentor/);
      count++;
      return '{"findings":[]}';
    };
    await dispatch(config, "single", input, () => engine, undefined, voice);
    assert.equal(count, 1);
  }
});

test("local Codex subscription is explicit and Jev reserves one adaptive call", async () => {
  const { routes, preview } = await import("../src/router.ts");
  const raw = {
    ...config,
    codexModel: "gpt-6.1-terra",
    single: "codex",
    jev: true,
    planner: "codex",
  };
  assert.equal(preview(routes(raw, "single")).options[0]?.members[0]?.provider, "codex");
  const balanced = preview(routes(raw, "balanced"));
  assert.equal(balanced.planner?.provider, "codex");
  assert.deepEqual(
    balanced.options.map((p) => p.calls),
    [3, 4],
  );
  assert.deepEqual(
    preview(routes(raw, "quality")).options.map((p) => p.calls),
    [3, 4, 5],
  );
  assert.equal(preview(routes(raw, "speed")).options[0]?.calls, 1);
  assert.throws(() => routes({ ...raw, jev: "yes" }, "quality"));
});
test("only validated Jev hints reach the planner and failures preserve the evidence", async () => {
  const { choose } = await import("../src/planner.ts");
  const { routes } = await import("../src/router.ts");
  const menu = routes({ ...config, jev: true }, "balanced");
  const data = { task: "review", files: input.files };
  for (const bad of [false, true]) {
    let requests = 0;
    await choose(
      menu,
      "balanced",
      data,
      () => async (_, body) => {
        const payload = JSON.parse(body);
        assert.deepEqual(payload.input, data);
        assert.deepEqual(
          payload.hints,
          bad ? undefined : { complexity: "low", escalate: "no", change: "docs" },
        );
        return '{"scenario":"direct"}';
      },
      "synthetic",
      async () => {
        requests++;
        const answer = (choice: string, confidence = 1) => ({ type: "choice", choice, confidence });
        return Response.json({
          answers: {
            complexity: answer(bad ? "invalid" : "low"),
            specialist: answer("tests", 0.1),
            escalate: answer("no"),
            change: answer("docs"),
          },
          usage: { input_tokens: 5, output_tokens: 1 },
        });
      },
    );
    assert.equal(requests, 1);
  }
});

test("Jev credit exhaustion warns once without exposing provider text or changing delegation", async () => {
  const { choose } = await import("../src/planner.ts");
  const { routes } = await import("../src/router.ts");
  const menu = routes({ ...config, jev: true }, "balanced");
  for (const [status, code, expected] of [
    [402, "", "credits"],
    [429, "insufficient_quota", "credits"],
    [429, "rate_limit", "rate limit"],
    [401, "", "authentication"],
    [503, "", "unavailable"],
  ] as const) {
    let attempts = 0,
      plans = 0;
    const warnings: string[] = [];
    const selected = await choose(
      menu,
      "balanced",
      { task: "issue", title: "Failure", body: "synthetic issue" },
      () => async (_, payload) => {
        plans++;
        assert.equal(JSON.parse(payload).hints, undefined);
        return '{"scenario":"direct"}';
      },
      "synthetic",
      async () => {
        attempts++;
        return Response.json({ error: { code, message: "private text" } }, { status });
      },
      (message) => warnings.push(message),
    );
    assert.equal(selected.name, "direct");
    assert.equal(attempts, 1);
    assert.equal(plans, 1);
    assert.equal(warnings.length, 1);
    assert.ok(warnings[0]?.includes(expected));
    assert.doesNotMatch(warnings.join(""), /private text|synthetic/);
  }
});
