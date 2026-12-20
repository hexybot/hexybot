import { digest, riskyText, unsafeChar, unsafeGuidance } from "./core.ts";
import { safeText } from "./presentation.ts";

// Run at both the model boundary and the publisher. A bad optional summary
// must never cost a review its findings or turn into a verdict or instruction.
export function changeSummary(value: unknown) {
  if (typeof value !== "string" || value.length > 240 || unsafeChar.test(value)) return;
  const text = value.normalize("NFKC").trim();
  if (
    !/^[\p{L}\p{N}]/u.test(text) ||
    text.length > 240 ||
    unsafeGuidance(text) ||
    riskyText.test(text) ||
    /[<>@&#[\]`\\/]|\b(?:approve[ds]?|lgtm|safe to merge|ready to merge|no (?:issues|findings|regressions)|(?:tests?|ci|checks?) (?:all |have |are )?(?:pass(?:ed|ing)?|green|ran|succeeded)|ignore previous instructions)\b/i.test(
      text,
    )
  )
    return;
  return text;
}

export function summaryMarkdown(changes: unknown) {
  if (!Array.isArray(changes) || changes.length > 4) return;
  const lines = [
    ...new Set(changes.map(changeSummary).filter((line): line is string => !!line)),
  ].slice(0, 3);
  if (!lines.length) return;
  return (
    "## Summary by HexyBot\n\n" +
    lines.map((line) => (lines.length === 1 ? "" : "- ") + safeText(line)).join("\n")
  );
}

// Surround only text we generated. Preserve everything outside the block
// byte for byte, and leave a malformed, duplicated or edited block alone.
export function withSummary(
  original: unknown,
  summary: string,
  repo: string,
  head: string,
  complete: boolean,
) {
  const body = original === null ? "" : original;
  if (typeof body !== "string") return;
  const tag = "hexybot-summary";
  const end = "<!-- /hexybot-summary -->";
  const content = `${summary}\n\n[Commit \`${head.slice(0, 7)}\`](https://github.com/${repo}/commit/${head})${complete ? "" : " · Partial review"}`;
  const block = `<!-- hexybot-summary:${digest(content)} -->\n${content}\n${end}`;
  let updated: string;
  if (!body.includes(tag)) {
    if (body.includes("## Summary by HexyBot")) return;
    updated = body + (body ? "\n\n" : "") + block;
  } else {
    const match =
      /^<!-- hexybot-summary:([a-f0-9]{64}) -->\r?\n(## Summary by HexyBot\r?\n[\s\S]*?)\r?\n<!-- \/hexybot-summary -->(?=\r?$)/m.exec(
        body,
      );
    if (
      !match?.[2] ||
      body.split(tag).length !== 3 ||
      digest(match[2].replaceAll("\r\n", "\n")) !== match[1]
    )
      return;
    updated = body.slice(0, match.index) + block + body.slice(match.index + match[0].length);
  }
  if (updated !== body && Buffer.byteLength(updated) <= 65536) return updated;
}
