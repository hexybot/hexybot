import { concepts } from "./concepts.ts";
import { addedRows, digest, riskyText, type Snapshot, unsafeChar, unsafeGuidance } from "./core.ts";
import { usageText } from "./knowledge/index.ts";
import type { Personality } from "./personality.ts";
import { count, noFindings, safeText } from "./presentation.ts";

export type Finding = {
  path: string;
  line: number;
  severity: "high" | "medium" | "low";
  title: string;
  evidence: string;
  suggestion: string;
  replacement?: string;
  sourceQuote?: string;
};

const fail = (): never => {
  throw new Error("Invalid findings");
};
const gapMessages = {
  "missing-source": "Source required to verify the change was missing.",
  "missing-caller": "A caller or consumer required to verify the change was missing.",
  "truncated-diff": "The supplied diff appeared incomplete.",
} as const;
export type ContextGap = keyof typeof gapMessages;
export function contextGaps(value: unknown): ContextGap[] {
  if (value === undefined) return [];
  if (
    !Array.isArray(value) ||
    value.length > Object.keys(gapMessages).length ||
    new Set(value).size !== value.length ||
    !value.every((gap) => typeof gap === "string" && Object.hasOwn(gapMessages, gap))
  )
    return fail();
  return value;
}

const unsafe = (text: string) => unsafeChar.test(text) || riskyText.test(text);
export function validateFindings(value: unknown, snapshot: Snapshot): Finding[] {
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    Object.keys(value).length !== 1 ||
    !("findings" in value)
  )
    return fail();
  const raw = (value as { findings: unknown }).findings;
  if (!Array.isArray(raw) || raw.length > 10) return fail();
  const allowed = new Map(snapshot.files.map((file) => [file.path, new Set(file.lines)]));
  const sources = new Map<string, Map<number, string>>();
  const seen = new Set<string>();
  return raw.map((item): Finding => {
    if (!item || typeof item !== "object" || Array.isArray(item)) return fail();
    const f = item as Record<string, unknown>;
    if (
      Object.keys(f).length !== 6 + Number("replacement" in f) + Number("sourceQuote" in f) ||
      !["path", "line", "severity", "title", "evidence", "suggestion"].every((k) => k in f)
    )
      return fail();
    if (
      typeof f.path !== "string" ||
      f.path.length > 500 ||
      f.path.startsWith("/") ||
      f.path.split("/").includes("..") ||
      unsafe(f.path)
    )
      return fail();
    if (!Number.isSafeInteger(f.line) || !allowed.get(f.path)?.has(f.line as number)) return fail();
    if (!["high", "medium", "low"].includes(f.severity as string)) return fail();
    const limits = { title: 160, evidence: 600, suggestion: 400 } as const;
    for (const key of Object.keys(limits) as (keyof typeof limits)[]) {
      const str = f[key];
      if (
        typeof str !== "string" ||
        !str.trim() ||
        str.length > limits[key] ||
        unsafe(str) ||
        unsafeGuidance(str)
      )
        return fail();
    }
    const replacement = f.replacement;
    if (
      "replacement" in f &&
      (typeof replacement !== "string" ||
        !replacement.trim() ||
        replacement.length > 300 ||
        unsafe(replacement) ||
        unsafeGuidance(replacement) ||
        /[`@\r\n]|~~~/.test(replacement))
    )
      return fail();
    const quote = f.sourceQuote;
    if (
      "sourceQuote" in f &&
      (typeof quote !== "string" ||
        !quote.trim() ||
        quote.length > 600 ||
        unsafe(quote.replaceAll("\t", "")))
    )
      return fail();
    let exactSource = false;
    if (typeof quote === "string") {
      let rows = sources.get(f.path);
      if (!rows) {
        const file = snapshot.files.find((entry) => entry.path === f.path);
        if (!file) return fail();
        rows = addedRows(file.patch);
        sources.set(f.path, rows);
      }
      exactSource = rows.get(f.line as number) === quote;
    }
    const duplicateKey = `${f.path}\0${f.line}\0${f.title}`;
    if (seen.has(duplicateKey)) return fail();
    seen.add(duplicateKey);
    return {
      path: f.path,
      line: f.line as number,
      severity: f.severity as Finding["severity"],
      title: f.title as string,
      evidence: f.evidence as string,
      suggestion: f.suggestion as string,
      ...(exactSource && typeof quote === "string" ? { sourceQuote: quote } : {}),
      ...(exactSource && typeof replacement === "string" && replacement !== quote
        ? { replacement }
        : {}),
    };
  });
}

export type InlineComment = { path: string; line: number; side: "RIGHT"; body: string };
export function renderComment(
  snapshot: Snapshot,
  findings: Finding[],
  attribution?: string[],
  inline?: InlineComment[],
  history?: ReadonlyMap<string, boolean>,
  display: {
    style?: Personality;
    runtimeOnly?: boolean;
    insufficient?: number;
    gaps?: ContextGap[];
  } = {},
): string {
  const files = snapshot.files.length;
  const skipped = snapshot.skipped.length;
  const missing = snapshot.skipped.filter((item) => item.reason === "no text patch").length;
  const scope = skipped
    ? [
        `${count(skipped, "file")} skipped. Coverage is incomplete.`,
        missing ? `${count(missing, "file")} had no text patch.` : "",
        "Please check the skipped files separately.",
      ]
        .filter(Boolean)
        .join(" ")
    : "";
  if (!files)
    return [
      "## Review skipped",
      "There were no eligible added lines to review. No model or tests ran.",
      scope,
    ]
      .filter(Boolean)
      .join("\n\n");
  const style = display.style ?? "friendly";
  const heading = display.runtimeOnly
    ? "## Runtime check only"
    : display.insufficient || display.gaps?.length || skipped
      ? "## Review incomplete"
      : "## HexyBot advisory review";
  const out = [heading, ""];
  for (const gap of display.gaps ?? []) out.push(gapMessages[gap], "");
  if (display.insufficient)
    out.push(
      `The available context could not verify ${count(display.insufficient, "candidate finding")}.`,
      "",
    );
  const anchors = new Set<string>();
  const key = (f: Finding) => JSON.stringify([f.path, f.line]);
  const fingerprint = (f: Finding) =>
    digest([f.title, f.severity, f.evidence, f.suggestion, f.replacement ?? null]);
  const status = (f: Finding) => history?.get(JSON.stringify([f.path, f.line, fingerprint(f)]));
  const topic = (f: Finding) => {
    const terms = concepts(f.title);
    return terms.length >= 2 ? digest(terms) : undefined;
  };
  const levels = ["high", "medium", "low"];
  // Remove exact open repeats before ranking and applying the public limit.
  const visible = findings
    .map((f, i) => ({ f, by: attribution?.[i], resolved: status(f) }))
    .filter((row) => row.resolved !== false)
    .sort((a, b) => levels.indexOf(a.f.severity) - levels.indexOf(b.f.severity));
  const repeated = findings.length - visible.length;
  const shown = visible.slice(0, 10);
  if (display.runtimeOnly)
    out.push(
      "I checked the proposed Node typings against the pinned runtime. I didn’t review the rest of the diff or run tests. Use `@hexybot review` to review eligible changes.",
      "",
    );
  else {
    if (!findings.length && !display.insufficient && !display.gaps?.length)
      out.push(noFindings(style), "");
    else if (shown.length > 1) {
      const breakdown = levels.flatMap((level) => {
        const n = visible.filter((row) => row.f.severity === level).length;
        return n ? [`${n} ${level}`] : [];
      });
      out.push(`**${count(visible.length, "finding")}** · ${breakdown.join(" · ")}`, "");
    }
    out.push(
      [
        skipped
          ? `Reviewed added lines in ${files} of ${files + skipped} files.`
          : `Reviewed added lines in ${count(files, "file")}.`,
        scope,
        findings.length ? "Tests weren’t run." : "",
      ]
        .filter(Boolean)
        .join(" "),
      "",
    );
  }
  if (repeated)
    out.push(
      `${count(repeated, "finding")} ${repeated === 1 ? "is" : "are"} already open in existing threads.`,
      "",
    );
  if (visible.length > shown.length)
    out.push(`Showing 10 of ${visible.length} findings, highest severity first.`, "");
  if (inline) {
    for (const { f, resolved } of shown)
      if (resolved === undefined && f.severity !== "low" && anchors.size < 3) anchors.add(key(f));
    if (anchors.size) {
      const first = shown[0];
      if (first && first.resolved === undefined && anchors.has(key(first.f)))
        out.splice(2, 0, `**${safeText(first.f.title)}** (${first.f.severity})`, "");
      out.push(`See ${count(anchors.size, "inline thread")} on this commit.`, "");
    }
  }
  for (const { f, by, resolved } of shown) {
    const heading = `**${safeText(f.title)}** (${f.severity})`;
    const details = [
      safeText(f.evidence),
      `**Suggested fix** · ${safeText(f.suggestion)}`,
      ...(by ? [`Reported by ${by}`] : []),
    ];
    const subject = history && topic(f);
    if (subject && history && resolved === undefined) {
      const related = history.get(JSON.stringify([f.path, f.line, "topic", subject]));
      if (related !== undefined)
        details.unshift(
          related
            ? "Related resolved discussion on this line."
            : "Related open discussion on this line.",
        );
      else if (history.has(JSON.stringify([f.path, "outdated", "topic", subject])))
        details.unshift("Possibly related to an outdated discussion in this file.");
    }
    if (resolved)
      details.unshift("This issue may have returned. A related thread was previously resolved.");
    if (inline && resolved === undefined && f.severity !== "low" && anchors.has(key(f))) {
      const current = inline.find((c) => c.path === f.path && c.line === f.line);
      if (history) details.push(`<!-- hexybot-finding:${fingerprint(f)} -->`);
      if (subject) details.push(`<!-- hexybot-topic:${subject} -->`);
      const body = [heading, ...details].join("\n\n");
      if (current)
        current.body += `\n\n<details><summary>${safeText(f.title)} (${f.severity})</summary>\n\n${details.join("\n\n")}\n\n</details>`;
      else
        inline.push({
          path: f.path,
          line: f.line,
          side: "RIGHT",
          body: f.replacement ? [body, "", "```suggestion", f.replacement, "```"].join("\n") : body,
        });
      continue;
    }
    out.push([heading, `${safeText(f.path)}:${f.line}`, ...details].join("\n\n"), "");
  }
  if (snapshot.knowledge?.usage.length) out.push(usageText(snapshot.knowledge.usage), "");
  return out.join("\n").trimEnd();
}
