import { riskyText, type Snapshot, unsafeChar } from "./core.ts";

export type Finding = {
  path: string;
  line: number;
  severity: "high" | "medium" | "low";
  title: string;
  evidence: string;
  suggestion: string;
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
      Object.keys(f).length !== 6 ||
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
      if (typeof str !== "string" || !str.trim() || str.length > limits[key] || unsafe(str))
        return fail();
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

export function renderComment(
  snapshot: Snapshot,
  findings: Finding[],
  attribution?: string[],
): string {
  const out = [
    "## HexyBot advisory review",
    "",
    snapshot.skipped.length
      ? `Coverage is incomplete. Skipped ${snapshot.skipped.length} file(s).`
      : "Scoped to added lines in the supplied diff.",
    "",
  ];
  if (!findings.length) out.push("No validated findings. Tests were not run.");
  for (const [i, f] of findings.entries()) {
    out.push(
      `**${i + 1}. ${safeText(f.title)}** (${f.severity})`,
      "",
      ...(attribution?.[i] ? [`Reported by ${attribution[i]}`, ""] : []),
      `Location: ${safeText(f.path)}:${f.line}`,
      "",
      `Evidence: ${safeText(f.evidence)}`,
      "",
      `Suggestion: ${safeText(f.suggestion)}`,
      "",
    );
  }
  out.push(`Reviewed ${snapshot.files.length} file(s) · ${snapshot.bytes} bytes`);
  return out.join("\n");
}
