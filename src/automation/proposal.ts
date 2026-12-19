import { details, recommendationText, safeText } from "../presentation.ts";
import type { Policy } from "./policy.ts";

export function proposalText(
  p: Policy,
  input: {
    recommendation: string;
    choices?: string[];
    message: string;
    ref: string;
    base: string;
    automatic: boolean;
    waiting: boolean;
    task?: unknown;
    evidenceHash: string;
    instruction?: unknown;
  },
) {
  const {
    recommendation,
    message,
    ref,
    base,
    automatic,
    waiting,
    task,
    evidenceHash,
    instruction,
  } = input;
  const body = [recommendationText(recommendation, message, p.personality)];
  if (typeof instruction === "string") body.push(`**Requested change** · ${safeText(instruction)}`);
  const source =
    task === "ci"
      ? "CI run metadata"
      : task === "dependencies"
        ? "Dependency PR metadata"
        : task === "upstream-port"
          ? "Upstream patch"
          : undefined;
  const context = source ? [`${source} · evidence \`${evidenceHash.slice(0, 16)}\``] : [];
  if (recommendation === "clarify") {
    if (input.choices)
      body.push(
        input.choices.map((choice, i) => String(i + 1) + ". " + safeText(choice)).join("\n"),
        "Reply with a number or your own answer.",
      );
    body.push(
      "An owner can replace `<details>` with the answer in a new comment.",
      `\`@hexybot answer ${ref} <details>\``,
    );
  } else if (automatic || waiting) {
    const paths = (values?: string[]) => values?.map((path) => `\`${path}\``).join(", ") || "none";
    body.push(`**Editable files** · ${paths(p.paths)}`);
    if (p.createPaths?.length) body.push(`**Allowed creations** · ${paths(p.createPaths)}`);
    if (p.deletePaths?.length) body.push(`**Allowed removals** · ${paths(p.deletePaths)}`);
    context.push(
      `Read-only context · ${paths([...new Set([...(p.contextPaths ?? []), ...(p.workflow?.documents ?? [])])])}`,
      `Base \`${base}\``,
    );
    if (automatic)
      body.push(
        "**Draft queued.** The queue waits at least 15 minutes from acceptance. Add `hexybot:stop` to pause work.",
      );
    else if (recommendation === "accept")
      body.push("An owner can approve a draft for this request.", `\`@hexybot approve ${ref}\``);
    else
      body.push(
        "For a different scope, edit the issue and request fresh triage with `@hexybot triage`. No draft has started.",
        "The following command authorizes the **original request in full**. Only use it to override this recommendation.",
        `\`@hexybot approve-original ${ref}\``,
      );
  } else body.push("This is advice only. No draft was started.");
  if (waiting)
    body.push(`To close this proposal, an owner can comment \`@hexybot reject ${ref}\`.`);
  if (context.length) body.push(details("Proposal details", ...context));
  return body.join("\n\n");
}
