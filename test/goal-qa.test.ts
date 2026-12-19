import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";

const modulePath = "../runner/goal-qa.mjs";
test("goal discovery refuses unapproved actions and stops on repeated state", async () => {
  const { discover } = await import(modulePath);
  let clicks = 0;
  const driver = {
    observe: async () => ({ options: ["Add item"], result: "pending" }),
    click: async () => {
      clicks++;
    },
  };
  await assert.rejects(
    discover(driver, () => "Send money"),
    /Blocked/,
  );
  assert.equal(clicks, 0);
  await assert.rejects(
    discover(driver, () => "Add item"),
    /Stalled/,
  );
  assert.equal(clicks, 1);
});
test("checkout discovery replays the same steps on both revisions", {
  skip: !process.env.HEXYBOT_PLAYWRIGHT,
}, async () => {
  const { pilot } = await import(modulePath);
  const report = await pilot();
  assert.deepEqual(report.replay.steps, ["Add item", "Apply discount", "Checkout"]);
  assert.deepEqual(report.results, ["reproduced", "not reproduced"]);
  assert.equal(report.guided.falsePositives, 0);
  assert.equal(report.guided.detected, 1);
  assert.equal(report.explorer.actions, 6);
  assert.equal(report.guided.actions, 6);
  assert.doesNotMatch(JSON.stringify(report), /Send money|private/);
});

test("Gemini suggestions cannot override the action policy", async () => {
  const { gemini, discover } = await import(modulePath);
  const model = gemini("synthetic", async () =>
    Response.json({ candidates: [{ content: { parts: [{ text: "Send money" }] } }] }),
  );
  await assert.rejects(
    discover(
      {
        observe: async () => ({ options: ["Add item"], result: "pending" }),
        click: async () => assert.fail(),
      },
      model,
    ),
    /Blocked/,
  );
});

test("a changed replay cannot select another fixture or extend the click budget", async () => {
  const { replay } = await import(modulePath);
  await assert.rejects(replay("index.html?other", ["Help"]), /Unsupported replay fixture/);
  await assert.rejects(replay("index.html", ["Send money"]), /Invalid replay label/);
  await assert.rejects(
    replay("index.html", ["Help", "Add item", "Apply discount", "Checkout"]),
    /Invalid replay length/,
  );
});

test("CLI identifies failed operations without exposing untrusted error details", () => {
  for (const [args, stage] of [
    [["--replay", "private-missing-file"], "replay input"],
    [["--gemini"], "provider setup"],
    [[], "browser exploration"],
  ] as const) {
    const result = spawnSync(process.execPath, ["runner/goal-qa.mjs", ...args], {
      encoding: "utf8",
      env: { HEXYBOT_PLAYWRIGHT: "private-missing-module" },
    });
    assert.equal(result.status, 1);
    assert.equal(result.stderr.trim(), `Checkout pilot failed during ${stage}`);
  }
});
