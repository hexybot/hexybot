import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const modulePath = "../runner/browser-repair.mjs";
const scenario = {
  root: "public",
  entry: "index.html",
  steps: ["Save"],
  output: "output",
  initial: "Ready",
  actual: "Lost",
  expected: "Saved",
};

test("browser repairs reject ambiguous outcomes, unsafe paths and excessive steps", async () => {
  const { validate } = await import(modulePath);
  for (const change of [
    { expected: "Lost" },
    { actual: "" },
    { root: "../outside" },
    { entry: "https://example.org" },
    { steps: Array(9).fill("Save") },
    { steps: [""] },
    { output: "" },
  ])
    assert.throws(() => validate({ ...scenario, ...change }));
  validate(scenario);
});

test("only the approved visible symptom qualifies for repair", {
  skip: !process.env.HEXYBOT_PLAYWRIGHT,
}, async (t) => {
  const { probe } = await import(modulePath);
  const root = await mkdtemp(join(tmpdir(), "hexy-issue-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const run = async (value: string, extra = "") => {
    await writeFile(
      join(root, "index.html"),
      `<button onclick="document.querySelector('output').textContent='${value}'">Save</button><output>Ready</output>${extra}`,
    );
    return probe(root, { ...scenario, root: "." });
  };
  await writeFile(
    join(root, "index.html"),
    `<button onclick="setTimeout(()=>document.querySelector('output').textContent='Lost',300)">Save</button><output>Saved</output>`,
  );
  await assert.rejects(probe(root, { ...scenario, root: "." }));
  await writeFile(
    join(root, "index.html"),
    `<button onclick="setTimeout(()=>document.querySelector('output').textContent='Lost',300)">Save</button><output>Ready</output>`,
  );
  assert.equal(await probe(root, { ...scenario, root: "." }), 42);
  assert.equal(await run("Lost"), 42);
  assert.equal(await run("Saved"), 0);
  await assert.rejects(run("Unexpected"));
  await assert.rejects(run("Lost", "<script>throw Error('private')</script>"));
  await assert.rejects(run("Saved", "<output>Lost</output>"));
});
