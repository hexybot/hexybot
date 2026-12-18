import assert from "node:assert/strict";
import test from "node:test";
import { jobSlots } from "../src/automation/gateway-resources.ts";

test("busy workers yield their global slots to waiting repositories even after errors", async () => {
  const run = jobSlots(2);
  const order: string[] = [];
  let active = 0,
    peak = 0;
  const task = (name: string) =>
    run(async () => {
      order.push(name);
      peak = Math.max(peak, ++active);
      await new Promise((resolve) => setImmediate(resolve));
      active--;
      if (name === "bad") throw Error("synthetic");
    });
  await Promise.all([
    task("a").then(() => task("a")),
    assert.rejects(task("bad")),
    task("b"),
    task("c"),
  ]);
  assert.equal(peak, 2);
  assert.deepEqual(order, ["a", "bad", "b", "c", "a"]);
});
