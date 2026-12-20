import { channel } from "node:diagnostics_channel";
import { appPattern } from "./app-identity.ts";
export const riskyText =
  /(?:gh[pousr]_|github_pat_|sk-[a-z-]*|xox[baprs]-)[\w-]{16,}|(?:AKIA|ASIA)[A-Z0-9]{16}|-----BEGIN [A-Z ]*PRIVATE KEY-----|(?:api[-_]?key|secret|token|password|passwd|authorization)["']?\s*[:=]\s*["'`]?[^\s"']{4,}|:\/\/[^/\s]+:[^/\s]+@/i;
export const unsafeChar = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\uFFFD]/u;

export function instructionOverride(text: string) {
  const normalized = text.normalize("NFKC");
  if (
    unsafeChar.test(normalized.replace(/[\r\n\t]/g, "")) ||
    /<!--|<\/?(?:system|assistant|developer|tool)\b|<[^>\n]{1,256}\bhidden\b/i.test(normalized)
  )
    return true;
  return (
    appPattern(/(?:^|\s)[@/]hexybot\b/i).test(normalized) ||
    /(?:^|\s)[@/]hexybot\b|\b(?:ignore|disregard|override)\s+(?:all\s+)?(?:previous|prior|system|developer)\s+(?:instructions?|messages?|prompts?)\b/i.test(
      normalized,
    )
  );
}
type Source = "diff" | "context" | "issue" | "comment" | "tracker" | "agent" | "finding";
const audit = channel("hexybot.security");
export class RejectedContent extends Error {
  constructor() {
    super("Rejected untrusted content");
  }
}

// Never put text, offsets, credentials or tenant identifiers in the event.
export function scan(source: Source, text: string, key?: string) {
  const incomplete = text.length > 262144;
  const rules: string[] = [];
  if (incomplete) rules.push("scan-limit");
  else {
    if (
      riskyText.test(text) ||
      (key && (text.includes(key) || text.includes(encodeURIComponent(key))))
    )
      rules.push("credential");
    if (unsafeChar.test(text.replace(/[\r\n\t]/g, ""))) rules.push("control");
    else if (instructionOverride(text)) rules.push("instruction");
  }
  const block = rules.some((rule) => rule !== "instruction" || source !== "diff");
  const result = Object.freeze({
    source,
    rules: Object.freeze(rules),
    severity: block ? "high" : rules.length ? "medium" : "none",
    coverage: incomplete ? "incomplete" : "complete",
    decision: block ? "block" : rules.length ? "warn" : "allow",
  } as const);
  if (rules.length) audit.publish(result);
  return result;
}
