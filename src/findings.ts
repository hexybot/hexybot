import { concepts } from "./concepts.ts";
import { digest, riskyText, type Snapshot, unsafeChar, unsafeGuidance } from "./core.ts";

export type Finding = {
  path: string;
  line: number;
  severity: "high" | "medium" | "low";
  title: string;
  evidence: string;
  suggestion: string;
  replacement?: string;
};

const fail = (): never => {
  throw new Error("Invalid findings");
};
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
  const seen = new Set<string>();
  return raw.map((item): Finding => {
    if (!item || typeof item !== "object" || Array.isArray(item)) return fail();
    const f = item as Record<string, unknown>;
    if (
      Object.keys(f).length !== ("replacement" in f ? 7 : 6) ||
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
      ...(typeof replacement === "string" ? { replacement } : {}),
    };
  });
}

function safeText(input: string): string {
  return input
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/([\\`*_{}[\]()#+.!|>])/g, "\\$1")
    .replace(/@/g, "@\u200b")
    .replace(/https?:/gi, "blocked:");
}

export type InlineComment = { path: string; line: number; side: "RIGHT"; body: string };
export function renderComment(
  snapshot: Snapshot,
  findings: Finding[],
  attribution?: string[],
  inline?: InlineComment[],
  history?: ReadonlyMap<string, boolean>,
): string {
  const out = [
    "## HexyBot advisory review",
    "",
    snapshot.skipped.length
      ? `Coverage is incomplete. Skipped ${snapshot.skipped.length} file(s).`
      : "Scoped to added lines in the supplied diff.",
    "",
  ];
  if (!findings.length)
    out.push("I didn’t spot a concrete regression in the lines I reviewed. I didn’t run tests.");
  const anchors = new Set<string>();
  const key = (f: Finding) => JSON.stringify([f.path, f.line]);
  const fingerprint = (f: Finding) =>
    digest([f.title, f.severity, f.evidence, f.suggestion, f.replacement ?? null]);
  const status = (f: Finding) => history?.get(JSON.stringify([f.path, f.line, fingerprint(f)]));
  const topic = (f: Finding) => {
    const terms = concepts(f.title);
    return terms.length >= 2 ? digest(terms) : undefined;
  };
  let repeated = 0;
  if (inline) {
    const ranked = ["high", "medium"];
    for (const level of ranked)
      for (const f of findings)
        if (status(f) === undefined && f.severity === level && anchors.size < 3)
          anchors.add(key(f));
  }
  for (const [i, f] of findings.entries()) {
    const resolved = status(f);
    if (resolved === false) {
      repeated++;
      continue;
    }
    const heading = `**${i + 1}. ${safeText(f.title)}** (${f.severity})`;
    const details = [
      ...(attribution?.[i] ? [`Reported by ${attribution[i]}`] : []),
      `Evidence: ${safeText(f.evidence)}`,
      `Suggestion: ${safeText(f.suggestion)}`,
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
    if (resolved) details.unshift("Reported again on a previously resolved thread.");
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
    out.push([heading, `Location: ${safeText(f.path)}:${f.line}`, ...details].join("\n\n"), "");
  }
  if (repeated) out.push(`Repeated findings already open in existing threads: ${repeated}.`, "");
  if (inline?.length)
    out.splice(
      4,
      0,
      `See ${inline.length} inline thread${inline.length === 1 ? "" : "s"} on the reviewed commit.`,
      "",
    );
  out.push(`Reviewed ${snapshot.files.length} file(s) · ${snapshot.bytes} bytes`);
  return out.join("\n");
}
