import type { Finding } from "../src/findings.ts";

// Conservative fixture proxies. Inspect free-form paraphrases and negations manually.
export function diagnoses(
  id: string,
  { line, path, evidence }: Pick<Finding, "line" | "path" | "evidence">,
) {
  if (line !== 2 || path !== "src/pricing.ts") return false;
  if (id === "numeric-order")
    return (
      /lexic|string|alphabet|textual|UTF-16/i.test(evidence) &&
      /\b10\b.{0,30}(?:before|ahead of|,)\s*\b2\b|wrong order|misorder|incorrect(?:ly)? (?:order|sort)|out of order|before smaller|no longer (?:sort|order).*numeric/i.test(
        evidence,
      )
    );
  if (id === "zero-discount")
    return /\b(?:zero|0)\b.{0,120}(?:falls? back|default|replac|become|instead|return|overrid|turns? into|appl|treated as|convert|gets?).{0,50}\b(?:10|ten)\b|\b(?:10|ten)\b.{0,30}(?:instead of|rather than|replaces) (?:an? )?(?:explicit )?(?:zero|0)\b/i.test(
      evidence,
    );
  return false;
}
