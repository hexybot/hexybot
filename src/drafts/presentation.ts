import { riskyText, unsafeGuidance } from "../core.ts";
import type { Personality } from "../personality.ts";
import { count, details } from "../presentation.ts";

type Change = { verb: "Created" | "Updated" | "Removed"; path: string };
type Draft = {
  style?: Personality;
  base: string;
  tree: string;
  marker: string;
  changes: Change[];
  issueNumber?: number;
  issueTitle?: string;
  parent?: number;
  checks: number;
  sparse?: boolean;
  repair?: boolean;
  probe?: boolean;
};

// The same-repository issue is a label for the goal, never evidence of a result.
// Never use an external ticket, model summary, diagnostics or raw task instructions.
function issueSubject(value: string | undefined) {
  if (!value || riskyText.test(value) || unsafeGuidance(value)) return;
  const title = value.replace(/^\[(bug|feature|enhancement)\] +/i, "").trim();
  if (
    !/^[\p{L}\p{N}][\p{L}\p{N} ,'-]{4,87}$/u.test(title) ||
    /\b(?:approv\w*|merg\w*|verified|passed|secrets?|password|credentials?|tokens?)\b/i.test(title)
  )
    return;
  return title;
}

export function reviewRequest(style: Personality = "friendly") {
  switch (style) {
    case "concise":
      return "Review the diff and confirm required CI before merging.";
    case "professional":
      return "Please review the proposed changes and verify that required CI has passed before merging.";
    case "mentor":
      return "Try the changed behavior with a typical input and a boundary case. Compare the results with the request, then review the diff and confirm required CI before merging.";
    default:
      return "Please review the diff, try the changed behavior and confirm required CI before merging.";
  }
}

export function draftText(d: Draft) {
  const first = d.changes[0];
  if (!first) throw new Error("A draft needs at least one change.");
  const action = first.verb === "Created" ? "Add" : first.verb === "Removed" ? "Remove" : "Update";
  const more = d.changes.length - 1;
  const fallback = `${action} ${first.path.length <= 72 ? first.path : first.path.split("/").at(-1)}${more ? ` and ${count(more, "more file")}` : ""}`;
  const subject = d.issueNumber && !d.parent ? issueSubject(d.issueTitle) : undefined;
  const title = d.parent ? `${fallback} (follow-up to #${d.parent})` : (subject ?? fallback);
  const goal = d.parent
    ? `This draft targets the branch for #${d.parent}. Review it alongside that PR.`
    : d.issueNumber
      ? `${subject ? `Requested change — ${subject}. ` : ""}Related to #${d.issueNumber}.`
      : "";
  const files = d.changes.map((c) => `- ${c.verb} \`${c.path}\``).sort();
  const summary = files.join("\n");
  const before = d.repair ? "Baseline reproduced the approved regression." : "Baseline passed.";
  const legacy = `${d.marker}\n\nVerified tree \`${d.tree}\` against \`${d.base}\`.\n\n${summary}\n\n${before} Candidate passed the configured check.${d.probe ? " Regression probe passed." : ""}\n\nReview the diff and required CI before merging.`;
  const verification = [
    d.repair
      ? "The main check reproduced the approved failure on the base revision and passed on this draft."
      : d.checks === 1
        ? "The configured check passed on the base revision and on this draft."
        : `All ${d.checks} configured checks passed on both revisions.`,
    d.repair && d.checks > 1
      ? `The ${count(d.checks - 1, "additional check")} passed on both revisions.`
      : "",
    d.probe ? "The regression probe failed on the base revision and passed on this draft." : "",
    d.sparse ? "Verification covered only the selected files." : "",
  ]
    .filter(Boolean)
    .join(" ");
  const body = [
    goal,
    "## What changed",
    files.slice(0, 12).join("\n"),
    files.length > 12 ? `See the diff for ${count(files.length - 12, "more file")}.` : "",
    "## Verification",
    verification,
    reviewRequest(d.style),
    details(
      "Verification details",
      `Base \`${d.base}\` · Verified tree \`${d.tree}\``,
      `\`${d.marker}\``,
    ),
  ]
    .filter(Boolean)
    .join("\n\n");
  return { title, body, legacy };
}
