import { riskyText, unsafeGuidance } from "../core.ts";
import {
  changeKind,
  type DraftFormat,
  type Kind,
  type Layout,
  styledTitle,
} from "../github/repository-style.ts";
import type { Personality } from "../personality.ts";
import { count, details } from "../presentation.ts";
import { shaPattern } from "./tree.ts";
import type { Stage } from "./workflow.ts";

const stageDescription: Record<Stage, string> = {
  baseline: "Checking the pinned base",
  generating: "Generating a candidate",
  verifying: "Checking the candidate",
  reviewing: "Reviewing the candidate",
  revising: "Revising the candidate",
  publishing: "Reconciling or publishing the draft",
};

export function draftProgress(stage: Stage, tree?: string) {
  const verification =
    stage === "publishing" && tree && shaPattern.test(tree)
      ? ` Verified Git tree \`${tree}\`.`
      : "";
  const recovery =
    stage === "publishing"
      ? " If publication is interrupted, check the repository for an existing draft before retrying."
      : "";
  return `- ${stageDescription[stage]}.${verification}${recovery}\n\n`;
}

type Change = { verb: "Created" | "Updated" | "Removed"; path: string };
type Draft = {
  style?: Personality;
  format?: DraftFormat;
  base: string;
  tree: string;
  marker: string;
  changes: Change[];
  issueNumber?: number;
  issueTitle?: string;
  parent?: number;
  checks: number;
  hookTooling?: string[];
  sparse?: boolean;
  repair?: boolean;
  probe?: boolean;
  criteria?: string[];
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
    case "direct":
      return "Check the diff against the request and verify required CI before merging.";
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

export function draftKind(d: Draft): Kind {
  if (d.changes.every(({ path }) => /^(?:docs\/)|\.(?:md|mdx|rst)$/i.test(path))) return "docs";
  if (d.changes.every(({ path }) => /(?:^|\/)(?:tests?|__tests__)\/|\.(?:test|spec)\./.test(path)))
    return "test";
  if (d.repair || d.probe) return "fix";
  if (d.issueNumber && !d.parent) return changeKind(d.issueTitle);
  return "chore";
}

function renderSections(
  sections: Layout,
  goal: string,
  subject: string,
  changes: string,
  verification: string,
  review: string,
) {
  const output: string[] = [];
  const has = (role: string) => sections.some((section) => section.role === role);
  const pending = { goal, changes, verification, review };
  function take(key: keyof typeof pending) {
    const text = pending[key];
    pending[key] = "";
    return text;
  }
  if (!has("related") && !has("summary") && !has("changes")) output.push(take("goal"));
  if (!has("summary") && !has("changes")) output.push(take("changes"));
  for (const { heading, role, checklist } of sections) {
    const content: string[] = [];
    switch (role) {
      case "summary":
      case "changes":
        if (!has("related") && (role === "summary" || !has("summary"))) content.push(take("goal"));
        if (role === "changes" || !has("changes")) content.push(take("changes"));
        else if (!content.some(Boolean)) content.push(subject);
        break;
      case "related":
        content.push(take("goal"));
        break;
      case "verification":
        content.push(take("verification"));
        break;
      case "review": {
        const request = take("review");
        if (request) content.push(checklist ? `- [ ] ${request}` : request);
        break;
      }
      case "risk":
        content.push(
          "Check the affected behavior before merging. If the change causes a regression after merge, revert this PR and rerun the checks.",
        );
        break;
    }
    if (content.some(Boolean)) output.push(heading, ...content);
  }
  if (pending.verification && sections.length) output.push("## Verification");
  output.push(pending.verification, pending.review);
  return output.filter(Boolean).join("\n\n");
}

export function draftText(d: Draft) {
  const first = d.changes[0];
  if (!first) throw new Error("A draft needs at least one change.");
  const action = first.verb === "Created" ? "Add" : first.verb === "Removed" ? "Remove" : "Update";
  const more = d.changes.length - 1;
  const fallback = `${action} ${first.path.length <= 72 ? first.path : first.path.split("/").at(-1)}${more ? ` and ${count(more, "more file")}` : ""}`;
  const subject = d.issueNumber && !d.parent ? issueSubject(d.issueTitle) : undefined;
  const kind = draftKind(d);
  const headline = styledTitle(fallback, kind, d.format?.commit);
  const title = styledTitle(
    d.parent ? `${fallback} (follow-up to #${d.parent})` : (subject ?? fallback),
    kind,
    d.format?.title,
  );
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
    d.criteria?.length
      ? "Acceptance checks passed on this draft for " +
        d.criteria.map((id) => `\`${id}\``).join(", ") +
        "."
      : "",
    d.hookTooling?.length
      ? `Detected ${d.hookTooling.join(", ")} on the base revision. Publishing through GitHub bypasses local Git hooks. Confirm that the verifier or CI covers their checks.`
      : "",
    d.sparse ? "Verification covered only the selected files." : "",
  ]
    .filter(Boolean)
    .join(" ");
  const changes = [
    files.slice(0, 12).join("\n"),
    files.length > 12 ? `See the diff for ${count(files.length - 12, "more file")}.` : "",
  ]
    .filter(Boolean)
    .join("\n\n");
  const review = reviewRequest(d.style);
  const receipt = details(
    "Verification details",
    `Base \`${d.base}\` · Verified tree \`${d.tree}\``,
    `\`${d.marker}\``,
  );
  const standard = (reason: string) =>
    [reason, "## What changed", changes, "## Verification", verification, review, receipt]
      .filter(Boolean)
      .join("\n\n");
  const previous = standard(goal);
  const reason = d.format?.refs ? goal.replace("Related to #", "Refs #") : goal;
  const body = d.format?.sections
    ? [
        renderSections(
          d.format.sections,
          reason,
          subject ?? fallback,
          changes,
          verification,
          review,
        ),
        receipt,
      ].join("\n\n")
    : standard(reason);
  return { title, body, legacy, previous, headline };
}
