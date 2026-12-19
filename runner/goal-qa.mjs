import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { inspect } from "./browser.mjs";
import { classifyReplay } from "./mobile/evidence.ts";

const objective = "Add item and apply discount before checkout";
const allowed = ["Help", "Add item", "Apply discount", "Checkout"];
const budget = 3;
const choose = ({ goal, options }) =>
  options.find((label) => goal.toLowerCase().includes(label.toLowerCase()));

const model = "gemini-3.1-flash-lite";
export function gemini(key, request = fetch) {
  assert(key, "Missing Gemini key");
  return async (input) => {
    const response = await request(
      `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
      {
        method: "POST",
        redirect: "error",
        signal: AbortSignal.timeout(10000),
        headers: { "content-type": "application/json", "x-goog-api-key": key },
        body: JSON.stringify({
          contents: [
            {
              parts: [
                {
                  text:
                    "Return only the exact next button label for this goal. " +
                    JSON.stringify(input),
                },
              ],
            },
          ],
          generationConfig: { maxOutputTokens: 128, temperature: 0 },
        }),
      },
    );
    assert(response.ok, "Provider unavailable");
    return (await response.json()).candidates?.[0]?.content?.parts?.at(-1)?.text?.trim();
  };
}

export async function discover(driver, provider = choose) {
  const steps = [],
    trace = [],
    seen = new Set();
  let state = await driver.observe();
  while (state.result === "pending") {
    const key = JSON.stringify(state);
    if (seen.has(key)) throw Error("Stalled");
    seen.add(key);
    assert(steps.length < budget, "Action limit");
    const action = await provider({ goal: objective, options: [...state.options] });
    assert(allowed.includes(action) && state.options.includes(action), "Blocked");
    await driver.click(action);
    steps.push(action);
    state = await driver.observe();
    trace.push({
      attempt: steps.length,
      intent: action,
      observed: state.result,
      progress: !seen.has(JSON.stringify(state)),
    });
  }
  return { steps, trace, result: state.result };
}

function browserDriver(page) {
  const button = (name) => page.getByRole("button", { name, exact: true });
  return {
    async observe() {
      const options = [];
      for (const label of allowed) {
        if ((await button(label).isVisible()) && (await button(label).isEnabled()))
          options.push(label);
      }
      const output = page.locator("output:visible");
      const total = await output.innerText();
      const result = total === "Total $8" ? "passed" : total === "Total $10" ? "failed" : "pending";
      return { options, result };
    },
    async click(label) {
      assert(allowed.includes(label), "Blocked");
      await button(label).click();
    },
  };
}

const fixtures = ["index.html", "index.html?fixed"];
async function run(entry, explore, hooks) {
  const report = await inspect(
    { root: join(import.meta.dirname, "goal"), entry, explore, strictAssets: true },
    undefined,
    hooks,
  );
  assert(report.ok, "Browser checks failed");
  return report.explored;
}

export async function replay(entry, steps) {
  assert(fixtures.includes(entry), "Unsupported replay fixture");
  assert(
    Array.isArray(steps) && steps.length > 0 && steps.length <= budget,
    "Invalid replay length",
  );
  assert(
    steps.every((label) => allowed.includes(label)),
    "Invalid replay label",
  );
  const samples = [];
  for (let i = 0; i < 2; i++) {
    await run(entry, 0, {
      async run(page) {
        const driver = browserDriver(page);
        for (const label of steps) await driver.click(label);
        const { result } = await driver.observe();
        samples.push({ captured: true, passed: result === "passed", missing: result === "failed" });
      },
    });
  }
  return classifyReplay(samples);
}

async function measure(probe) {
  const start = performance.now();
  const outcomes = [];
  let actions = 0;
  for (const entry of fixtures) {
    const sample = await probe(entry);
    outcomes.push(sample.result);
    actions += sample.actions;
  }
  return {
    outcomes,
    detected: Number(outcomes[0] === "failed"),
    falsePositives: Number(outcomes[1] === "failed"),
    actions,
    elapsedMs: Math.round(performance.now() - start),
    providerCostUsd: 0,
  };
}

export async function pilot(provider = choose, stage = () => {}) {
  stage("browser exploration");
  const explorer = await measure(async (entry) => {
    let result = "pending";
    const actions = await run(entry, budget, {
      async observe(page) {
        const observation = await browserDriver(page).observe();
        if (observation.result !== "pending") result = observation.result;
      },
    });
    return { actions, result };
  });
  stage("guided discovery");
  const discoveries = [];
  const guided = await measure(async (entry) => {
    let sample;
    await run(entry, 0, {
      async run(page) {
        sample = await discover(browserDriver(page), async (input) => {
          stage("provider inference");
          const label = await provider(input);
          stage("guided discovery");
          return label;
        });
      },
    });
    discoveries.push(sample);
    return { actions: sample.steps.length, result: sample.result };
  });
  if (provider !== choose) {
    guided.providerCostUsd = null;
    if (provider.model) guided.model = provider.model;
  }
  const { steps, trace } = discoveries[0];
  stage("independent replay");
  const results = [];
  for (const entry of fixtures) results.push(await replay(entry, steps));
  stage("outcome verification");
  assert.deepEqual(guided.outcomes, ["failed", "passed"]);
  assert.deepEqual(results, ["reproduced", "not reproduced"]);
  return {
    schema: 1,
    objective,
    explorer,
    guided,
    trace,
    replay: { steps, expected: "Total $8" },
    results,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  let operation = "provider setup";
  try {
    const provider = process.argv.includes("--gemini")
      ? gemini(process.env.GEMINI_API_KEY)
      : choose;
    delete process.env.GEMINI_API_KEY;
    delete process.env.GOOGLE_API_KEY;
    if (process.argv[2] === "--replay") {
      operation = "replay input";
      const report = JSON.parse(await readFile(process.argv[3], "utf8"));
      assert(report.schema === 1 && report.replay.expected === "Total $8");
      operation = "independent replay";
      const results = [];
      for (const entry of fixtures) results.push(await replay(entry, report.replay.steps));
      assert.deepEqual(results, ["reproduced", "not reproduced"]);
      console.log(JSON.stringify(results));
    } else {
      if (provider !== choose) provider.model = model;
      console.log(
        JSON.stringify(
          await pilot(provider, (stage) => {
            operation = stage;
          }),
          null,
          2,
        ),
      );
    }
  } catch {
    console.error(`Checkout pilot failed during ${operation}`);
    process.exitCode = 1;
  }
}
