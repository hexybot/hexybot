import { object, requireValue as ok, positiveId, sameName } from "../github/rest.ts";
import { gate, readGithub } from "./github.ts";
import { catalog, configure, report } from "./index.ts";

export async function recipeAction(
  step: "wip" | "recipes",
  name: string,
  event: unknown,
  repo: string,
  repoId: number,
  token: string,
) {
  const payload = object(event);
  const origin = object(payload.repository);
  ok(positiveId(repoId) && origin.id === repoId && sameName(origin.full_name, repo));
  if (step === "wip") {
    ok(name === "pull_request" && positiveId(payload.number));
    const head = object(object(payload.pull_request).head).sha;
    ok(typeof head === "string");
    const c = configure({ repo, repoId, recipes: ["wip"] });
    const clear = await gate(c, payload.number, head, token);
    return {
      pass: clear,
      summary: clear
        ? "No work-in-progress markers found."
        : "Hold this PR. Check draft status, the title and all commit messages for work-in-progress markers.",
    };
  }
  ok(name === "schedule" || name === "workflow_dispatch");
  const c = configure(JSON.parse(process.env.HEXYBOT_RECIPES ?? "{}"));
  ok(c.repoId === repoId && sameName(c.repo, repo));
  const result = report(c, await readGithub(c, token));
  const lines = ["# HexyBot maintenance", ""];
  for (const section of result.sections) {
    lines.push(`## ${catalog[section.id].name}`, "");
    if (section.incomplete)
      lines.push("Partial coverage. Check permissions, inputs and read limits.", "");
    if (!section.items.length && !section.incomplete) lines.push("No items found.", "");
    // Indent as literal text and neutralize links and mentions in untrusted titles.
    for (const item of section.items)
      lines.push(`    ${item.replaceAll("@", "＠").replaceAll("<", "‹").replaceAll("](", "] (")}`);
    lines.push("");
  }
  const summary = lines.join("\n");
  ok(Buffer.byteLength(summary) <= 500000);
  return { pass: result.sections.every((s) => !s.incomplete), summary };
}
