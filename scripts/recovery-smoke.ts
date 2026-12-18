import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { resume } from "../src/drafts/recovery.ts";
import { requireValue as ok } from "../src/github/rest.ts";
import { setup, teamEngine } from "../src/teams.ts";

const attempt = Number(process.env.STAGE);
const dir = process.env.RUNNER_TEMP ?? "";
const scope = {
  repoId: Number(process.env.GITHUB_REPOSITORY_ID),
  run: process.env.GITHUB_RUN_ID ?? "",
  approval: "a".repeat(64),
};
const plan = setup({
  HEXYBOT_REVIEW_PROFILES:
    '{"edge":{"provider":"command-code","model":"mock","secret":"HEXYBOT_MODEL_KEY"}}',
  HEXYBOT_ORCHESTRATION:
    '{"teams":{"team":{"lead":"default","workers":["edge"]}},"routes":{"draft":"team"}}',
}).draft;
ok(plan && dir && [1, 2].includes(attempt));
const previous =
  attempt === 1 ? undefined : readFileSync(join(dir, "hexybot-previous", "hexybot-next.bin"));
const state = resume(process.env.HEXYBOT_CHECKPOINT_KEY ?? "", scope, attempt, previous, (b) =>
  writeFileSync(join(dir, "hexybot-next.bin"), b),
);
let calls = 0;
const stop = new Error("simulated interruption");
const engine = teamEngine(
  plan.members,
  (m) => async (system) => {
    calls++;
    if (system.includes("Plan exactly")) return '{"assignments":["Check the boundary"]}';
    if (m.profile === "edge") return '{"note":"Verify the missing input"}';
    if (attempt === 1) throw stop;
    return "finished";
  },
  "draft",
  state.steps,
);
try {
  const answer = await engine("test", "{}", AbortSignal.timeout(3000));
  ok(attempt === 2 && calls === 1 && answer === "finished");
  console.log("Restored the approved team plan and specialist result on a separate runner.");
} catch (error) {
  if (error !== stop || attempt !== 1 || calls !== 3) throw error;
  console.log("Interrupted at final synthesis after saving both completed stages.");
}
