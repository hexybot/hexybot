import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { parse } from "yaml";
import { pinPlan } from "../scripts/pin-plan.ts";

test("installed and example jobs require reviewed pins and clean setup in order", () => {
  for (const name of ["follow", "hosted-draft"] as const) {
    for (const dir of [".github/workflows", "examples"]) {
      const workflow = parse(readFileSync(`${dir}/${name}.yml`, "utf8"));
      const steps = workflow.jobs[name === "follow" ? "follow" : "preview"].steps;
      assert.ok(pinPlan(name, steps));
      for (const index of [0, 1]) {
        const mutable = structuredClone(steps);
        mutable[index].uses = mutable[index].uses.split("@")[0] + "@main";
        assert.throws(() => pinPlan(name, mutable));
      }
      const moved = structuredClone(steps);
      moved[0].with.ref = "main";
      assert.throws(() => pinPlan(name, moved));
      assert.throws(() => pinPlan(name, steps.slice(0, -1)));
      if (name === "hosted-draft") {
        assert.throws(() =>
          pinPlan(
            name,
            steps.filter((s: { run?: string }) => !s.run?.startsWith("npm ci")),
          ),
        );
        assert.deepEqual(workflow.jobs.draft.steps.slice(0, 3), steps.slice(0, 3));
      }
    }
  }
});
