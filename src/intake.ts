import { riskyText, unsafeChar } from "./core.ts";
import { requireValue as ok } from "./github/rest.ts";

type Report = { title: string; body: string | null };
export type Repair = {
  signature: string;
  path: string;
  blob?: string;
  probe?: string[];
  goal: string;
};

export function intake(issue: Report) {
  const body = (issue.body ?? "").replaceAll("\r\n", "\n");
  const title = issue.title
    .replace(/^\[(bug|feature|enhancement)\]\s*/i, "")
    .trim()
    .replace(/\s+/g, " ");
  const response = (heading: string) => {
    const answer = body.split(`### ${heading}\n`)[1]?.split("\n### ")[0]?.trim();
    return !!answer && answer.length >= 10 && answer !== "_No response_";
  };
  const feature =
    /^\[(feature|enhancement)\]/i.test(issue.title) ||
    /### What would success look like\?|\b(?:add|introduce|support for|new (?:feature|option)|feature request)\b/i.test(
      `${title}\n${body.replace(/\bgit add\b/gi, "")}`,
    );
  const bug = /^\[bug\]/i.test(issue.title) || /### Smallest reproduction/i.test(body);
  const label = feature ? "enhancement" : bug ? "bug" : "question";
  const complete = feature
    ? response("What are you trying to get done?") && response("What would success look like?")
    : bug && response("Smallest reproduction") && response("Expected and actual behavior");
  const valid =
    title.length >= 10 &&
    title.length <= 150 &&
    !unsafeChar.test(title) &&
    !riskyText.test(title) &&
    !/[<>@]/.test(title);
  return { title: valid ? title : issue.title, label, clarify: !valid || !complete };
}

export function confirmedBug(issue: Report, rule: Repair, actualBlob: string) {
  ok(
    typeof rule.signature === "string" &&
      rule.signature.trim().length >= 10 &&
      typeof rule.goal === "string" &&
      rule.goal.trim() &&
      (rule.blob === undefined || /^[a-f0-9]{40}$/.test(rule.blob)) &&
      (rule.probe === undefined ||
        (Array.isArray(rule.probe) &&
          rule.probe.length > 0 &&
          rule.probe.length <= 32 &&
          rule.probe.every(
            (a) => typeof a === "string" && a.length > 0 && a.length <= 1024 && !a.includes("\0"),
          ))) &&
      (rule.blob !== undefined || rule.probe !== undefined),
  );
  const result = intake(issue);
  if (
    result.label === "bug" &&
    !result.clarify &&
    issue.body?.includes(rule.signature) &&
    (rule.blob === undefined || actualBlob === rule.blob)
  )
    return rule.goal;
  return undefined;
}
