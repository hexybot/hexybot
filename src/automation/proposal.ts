import { appSlug } from "../app-identity.ts";
import { details, githubAlert, recommendationText, safeText } from "../presentation.ts";
import type { Policy } from "./policy.ts";

// Only the queue supplies the signed reference. Without an answer the prefix is inert.
function command(ref: string, verb: "approve" | "approve-original" | "answer" | "reject") {
  return ["```text", `@${appSlug} ${verb} ${ref}`, "```"].join("\n");
}

export function overrideAdvice(ref: string) {
  return [
    githubAlert(
      "CAUTION",
      "Overriding this recommendation authorizes the **original request in full**.",
    ),
    details(
      "Override this recommendation",
      "Only an owner can authorize the original request. Post this in a new comment.",
      command(ref, "approve-original"),
    ),
  ].join("\n\n");
}

export function proposalText(
  p: Policy,
  input: {
    recommendation: string;
    choices?: string[];
    message: string;
    ref: string;
    base: string;
    automatic: boolean;
    canAutoDraft?: boolean;
    waiting: boolean;
    task?: unknown;
    evidenceHash: string;
    instruction?: unknown;
    answer?: unknown;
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
  if (typeof input.answer === "string")
    body.push(`**Clarified scope** · ${safeText(input.answer)}`);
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
      );
    body.push(
      input.choices
        ? "An owner can copy this into a new comment, then add a space and a choice number or their own answer."
        : "An owner can copy this into a new comment, then add a space and the answer.",
      command(ref, "answer"),
      input.canAutoDraft
        ? "I’ll reassess the issue. If the standing rule still applies, I can queue a draft automatically with a 15-minute correction window. Add `hexybot:stop` to block drafting."
        : p.mode === "triage"
          ? "I’ll update the recommendation. Drafting is disabled."
          : "I’ll reassess the issue and ask for approval before drafting.",
    );
  } else if (automatic || waiting) {
    const paths = (values?: string[]) => values?.map((path) => `\`${path}\``).join(", ") || "none";
    body.push(`**Editable files** · ${paths(p.paths)}`);
    if (p.createPaths?.length) body.push(`**Allowed creations** · ${paths(p.createPaths)}`);
    if (p.deletePaths?.length) body.push(`**Allowed removals** · ${paths(p.deletePaths)}`);
    context.push(
      `Read-only context · ${paths([...new Set([...(p.contextPaths ?? []), ...(p.workflow?.documents ?? [])])])}`,
      `Base \`${base}\``,
      "Verification runs the configured checks on the baseline and candidate.",
    );
    if (automatic)
      body.push(
        githubAlert(
          "IMPORTANT",
          "**Draft queued.** The queue waits at least 15 minutes from acceptance. Add `hexybot:stop` to pause work.",
        ),
      );
    else if (recommendation === "accept")
      body.push(
        "An owner can approve a draft by posting this in a new comment.",
        command(ref, "approve"),
      );
    else
      body.push(
        `For a different scope, edit the issue and request fresh triage with \`@${appSlug} triage\`. No draft has started.`,
        overrideAdvice(ref),
      );
  } else body.push("This is advice only. No draft was started.");
  if (waiting)
    body.push(
      details(
        "Close this proposal",
        "An owner can post this in a new comment. The issue stays open.",
        command(ref, "reject"),
      ),
    );
  if (context.length) body.push(details("Proposal details", ...context));
  return body.join("\n\n");
}
