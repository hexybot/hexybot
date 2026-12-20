import { escapeMessage } from "./core.ts";
import type { Personality } from "./personality.ts";

export function count(n: number, noun: string) {
  return `${n} ${noun}${n === 1 ? "" : "s"}`;
}

// Only pass host-composed Markdown to this wrapper.
export function details(label: string, ...lines: string[]) {
  return `<details><summary>${label}</summary>\n\n${lines.join("\n\n")}\n\n</details>`;
}

// Callers supply trusted Markdown, including any escaping of model text.
export function githubAlert(kind: "NOTE" | "IMPORTANT" | "WARNING" | "CAUTION", body: string) {
  return [`> [!${kind}]`, ...body.split("\n").map((line) => (line ? `> ${line}` : ">"))].join("\n");
}

export function noFindings(style: Personality) {
  switch (style) {
    case "direct":
      return "No concrete regressions found in the reviewed lines. I did not run tests.";
    case "concise":
      return "No concrete regressions found in the reviewed lines. Tests weren’t run.";
    case "professional":
      return "I found no concrete regression in the reviewed lines. I did not run tests.";
    case "mentor":
      return "I didn’t spot a concrete regression in the lines I reviewed. I didn’t run tests. Check the changed behavior with a representative input before merging.";
    default:
      return "I didn’t spot a concrete regression in the lines I reviewed. I didn’t run tests.";
  }
}

export function recommendationText(
  decision: string,
  message: string,
  style: Personality = "friendly",
) {
  const short = style === "direct" || style === "concise" || style === "professional";
  const heading =
    decision === "clarify"
      ? short
        ? "Clarification needed"
        : "One detail would help"
      : decision === "narrow"
        ? short
          ? "Smaller scope recommended"
          : "I’d start smaller"
        : decision === "decline"
          ? short
            ? "Recommendation to decline"
            : "I’d hold off on this change"
          : short
            ? "Ready for a proposal"
            : "This looks ready for a decision";
  const body = `**${heading}**\n\n${escapeMessage(message)}`;
  return decision === "clarify" ? githubAlert("IMPORTANT", body) : `⬡ ${body}`;
}

export function planText(message: string) {
  // The engine supplies a single plain line. Only the host can add list markup.
  const steps = message.trim().split(/\s+(?=\d+\. )/);
  if (steps.length < 2 || steps.length > 6 || !steps.every((v, i) => v.startsWith(`${i + 1}. `)))
    return escapeMessage(message);
  return steps.map((v, i) => `${i + 1}. ${escapeMessage(v.slice(3))}`).join("\n");
}

export function safeText(input: string): string {
  return input
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/([\\`*_{}[\]()#+.!|>])/g, "\\$1")
    .replace(/@/g, "@\u200b")
    .replace(/https?:/gi, "blocked:");
}
