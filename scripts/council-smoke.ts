import assert from "node:assert/strict";
import { council } from "../src/council.ts";
import { phase } from "../src/phases.ts";
import { catalog } from "../src/profiles.ts";
import { chat, route } from "../src/review.ts";

const config = route("command-code");
const members = council(catalog(config, { edge: { ...config, secret: "HEXYBOT_MODEL_KEY" } }), [
  "default",
  "edge",
]);
const team = process.env.MODE === "team" ? "team" : undefined;
const run = {
  team,
  id: "synthetic",
  config,
  members,
  ctx: {
    repo: "fixture/fixture",
    actor: "tester",
    triggeringActor: "tester",
    event: {},
    profile: team ?? "council",
  },
};
let published = false;
const api = {
  authorize: async () => ({ number: 1, commentId: 2, head: "a".repeat(40), base: "b".repeat(40) }),
  files: async () => [
    {
      path: "math.ts",
      patch:
        "@@ -1 +1 @@\n-export const minimum = (a: number, b: number) => Math.min(a, b);\n+export const minimum = (a: number, b: number) => Math.max(a, b);",
    },
  ],
  publish: async (_ctx: unknown, _auth: unknown, body: string) => {
    published =
      body.includes(team ? "Team team" : "Council and review details") &&
      body.includes("math\\.ts:1") &&
      body.includes("default") &&
      body.includes("edge");
  },
};
try {
  const packet = await phase({ ...run, step: "prepare", api });
  const report = await phase({
    ...run,
    step: "reason",
    packet,
    engine: async () => assert.fail(),
    worker: (member) => chat(member, process.env.HEXYBOT_MODEL_KEY ?? ""),
  });
  await phase({ ...run, step: "publish", report, api });
  assert.ok(published);
  console.log("Reviewers flagged the synthetic regression.");
} catch {
  console.error("Review pilot failed to validate the synthetic regression.");
  process.exitCode = 1;
}
