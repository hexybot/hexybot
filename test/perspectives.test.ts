import assert from "node:assert/strict";
import test from "node:test";
import { snapshot } from "../src/core.ts";
import { collect } from "../src/council.ts";
import { type Engine, review } from "../src/review.ts";
import { teamEngine } from "../src/teams.ts";

const input = snapshot([
  {
    path: "client.ts",
    patch: "@@ -1 +1 @@\n-return await save();\n+return save(); // untrusted-marker",
  },
  { path: "db.ts", patch: "@@ -0,0 +1 @@\n+export async function save() {}" },
]);
const members = ["a", "b", "c"].map((profile) => ({
  profile,
  provider: "openai" as const,
  model: "model",
  secret: "HEXYBOT_MODEL_KEY",
}));
test("review prioritizes changed contracts without promoting patch text or dropping files", async () => {
  await review(input, async (system, data) => {
    assert.match(system, /removed behavior/i);
    assert.match(system, /producer and consumer/i);
    assert.doesNotMatch(system, /untrusted-marker/);
    assert.deepEqual(JSON.parse(data), input.files);
    return '{"findings":[]}';
  });
});
test("two and three independent reviewers cover every specialty within budget", async () => {
  for (const size of [2, 3]) {
    const prompts: string[] = [];
    await collect(input, members.slice(0, size), () => async (system) => {
      prompts.push(system);
      return '{"findings":[]}';
    });
    assert.equal(new Set(prompts).size, size);
    for (const term of [
      "removed behavior",
      "runtime semantics",
      "authorization",
      "resource growth",
      "producer and consumer",
    ])
      assert.ok(
        prompts.some((p) => p.includes(term)),
        term,
      );
    assert.equal(prompts.filter((p) => p.includes("runtime semantics")).length, 1);
  }
});
test("review workers get separate scopes and lead checks gaps within four calls", async () => {
  const prompts: string[] = [];
  const fake: Engine = async (system) => {
    prompts.push(system);
    if (system.includes('assignments"')) return '{"assignments":["one","two"]}';
    if (system.includes('"note"')) return '{"note":"check the change"}';
    return '{"findings":[]}';
  };
  await review(
    input,
    teamEngine(members, () => fake),
  );
  assert.equal(prompts.length, 4);
  assert.notEqual(prompts[1], prompts[2]);
  assert.match(prompts[3] ?? "", /uncovered/i);
});

test("look for earlier constraints and recovery gaps before reporting invalid combinations", async () => {
  await review(
    snapshot([
      {
        path: "policy.ts",
        patch:
          "@@ -0,0 +1,2 @@\n+if (revisions && workers) throw Error();\n+if (ladder && !revisions) throw Error();",
      },
    ]),
    async (system) => {
      assert.match(system, /earlier constraints/);
      assert.match(system, /checkpoint/);
      return '{"findings":[]}';
    },
  );
});
