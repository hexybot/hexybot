import { riskyText, unsafeChar } from "./core.ts";
import { requireValue as ok } from "./github/rest.ts";
import { githubAlert } from "./presentation.ts";

type Report = { title: string; body: string | null };
export type Repair = {
  signature: string;
  path: string;
  blob?: string;
  probe?: string[];
  goal: string;
};

function assess(issue: Report) {
  const body = (issue.body ?? "").replaceAll("\r\n", "\n");
  const title = issue.title
    .replace(/^\[(bug|feature|enhancement)\]\s*/i, "")
    .trim()
    .replace(/\s+/g, " ");
  const supplied = (answer?: string) =>
    !!answer && answer.length >= 10 && answer !== "_No response_";
  // Count the submitted answer, excluding headings and even unfinished template comments.
  const hasDescription = () =>
    supplied(
      body
        .split(/<!--[\s\S]*?(?:-->|$)/)
        .join("")
        .split("\n")
        .map((line) => line.trim())
        .filter((line) => line && line !== "_No response_" && !/^#{1,6}(?:\s|$)/.test(line))
        .join(" "),
    );
  // Only the original bug form can qualify a report for an automatic repair.
  const response = (heading: string, source = body) =>
    supplied(source.split(`### ${heading}\n`)[1]?.split("\n### ")[0]?.trim());
  const featureBody = body.replace(/^## /gm, "### ");
  const classificationBody = body.replace(
    /### Smallest reproduction\n[\s\S]*?(?=\n### |$)/g,
    (section) =>
      section.replace(/\b(click|tap|press)[ \t]+(?:on[ \t]+)?["‘“']?add[ \t]+item\b/gi, "$1 item"),
  );
  const feature =
    /^\[(feature|enhancement)\]/i.test(issue.title) ||
    /###? What would success look like\?|\b(?:add|introduce|support for|new (?:feature|option)|feature request)\b/i.test(
      `${title}\n${classificationBody}`.replace(/\bgit[ \t]+add\b/gi, "git"),
    );
  const bug = /^\[bug\]/i.test(issue.title) || /### Smallest reproduction/i.test(body);
  const label = feature ? "enhancement" : bug ? "bug" : "question";
  const valid =
    title.length >= 10 &&
    title.length <= 150 &&
    !unsafeChar.test(title) &&
    !riskyText.test(title) &&
    !/[<>@]/.test(title);
  const question = !valid
    ? "Could you give this issue a short, descriptive title of 10 to 150 characters?"
    : feature
      ? !response("What are you trying to get done?", featureBody)
        ? "What are you trying to do, and where do you get stuck?"
        : !response("What would success look like?", featureBody)
          ? "What would one successful result look like?"
          : undefined
      : bug
        ? !response("Smallest reproduction")
          ? "What’s the smallest example that reproduces the problem?"
          : !response("Expected and actual behavior")
            ? "What did you expect to happen, and what happened instead?"
            : undefined
        : hasDescription()
          ? undefined
          : "What would you like help with? Please include a small example.";
  // The form prefix belongs to the repository. Strip it only for classification.
  const tidy = issue.title.trim().replace(/\s+/g, " ");
  return { title: valid ? tidy : issue.title, label, question };
}

export function intake(issue: Report) {
  const { title, label, question } = assess(issue);
  return { title, label, clarify: !!question };
}

export function intakeQuestion(issue: Report) {
  const { question } = assess(issue);
  return question && githubAlert("IMPORTANT", question);
}

export function confirmedBug(issue: Report, rule: Repair, actualBlob: string) {
  ok(
    typeof rule.signature === "string" &&
      rule.signature.trim().length >= 10 &&
      typeof rule.goal === "string" &&
      rule.goal.trim() &&
      (rule.blob === undefined || /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(rule.blob)) &&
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
