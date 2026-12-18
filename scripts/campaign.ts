import { readFileSync, statSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { type Access, planFor, runCampaign } from "../src/automation/campaign.ts";
import { cachedEngine } from "../src/automation/campaign-cache.ts";
import { digest } from "../src/core.ts";
import { requireValue as ok } from "../src/github/rest.ts";
import { chat, route } from "../src/review.ts";

async function main() {
  const root = process.env.HEXYBOT_CAMPAIGN_DIR;
  ok(root && isAbsolute(root) && statSync(root).isDirectory() && !(statSync(root).mode & 0o077));
  const read = (name: string) => readFileSync(join(root, name), "utf8");
  const raw = JSON.parse(read("plan.json"));
  const plan = planFor(raw),
    signature = digest(raw);
  if (process.argv[2] === "preview") {
    console.log(
      JSON.stringify({
        repositories: plan.repositories.map((p) => p.repo),
        approval: `verify:${signature}`,
      }),
    );
    return;
  }
  ok(process.argv[2] === "run");
  const approval = () => {
    ok(digest(JSON.parse(read("plan.json"))) === signature);
    return read("approval").trim();
  };
  const env = process.env;
  const key = env.HEXYBOT_CHECKPOINT_KEY;
  ok(key);
  const release = approval().startsWith("release:");
  const accounts = new Map<number, Access>();
  for (const item of plan.repositories) {
    const prefix = `HEXYBOT_CAMPAIGN_${plan.installation}_${item.id}_`;
    const token = env[`${prefix}READ`],
      write = env[`${prefix}WRITE`];
    ok(token && (!release || write));
    const engine = release
      ? async () => {
          throw Error("Missing approved edit");
        }
      : chat(
          route(env[`${prefix}PROVIDER`] ?? "openai", env[`${prefix}MODEL`]),
          env[`${prefix}KEY`] ?? "",
        );
    accounts.set(item.id, {
      read: token,
      write: release ? write : undefined,
      engine: cachedEngine(root, key, signature, item.id, release, engine),
    });
  }
  const result = await runCampaign(
    raw,
    (id) => {
      const account = accounts.get(id);
      ok(account);
      return account;
    },
    approval,
  );
  console.log(
    JSON.stringify({
      result,
      ...(release ? {} : { approval: `release:${signature}:${digest(result)}` }),
    }),
  );
}
main().catch(() => {
  console.error(
    "Campaign stopped. Check the plan, approval, repository access, verification and encrypted state.",
  );
  process.exitCode = 1;
});
