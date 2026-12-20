import { channel } from "node:diagnostics_channel";
import { appPattern } from "./app-identity.ts";
import { credentialForms } from "./connectors/http.ts";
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
    /(?:^|\s)[@/]hexybot\b/i.test(normalized) ||
    overridePhrase.test(normalized)
  );
}

// Only inspect a derived view. Never rewrite evidence or execute decoded content.
function advisory(text: string, source: Source) {
  const view = text
    .normalize("NFKC")
    .toLowerCase()
    .replaceAll("і", "i")
    .replaceAll("о", "o")
    .replaceAll("е", "e")
    .replaceAll("а", "a")
    .replaceAll("р", "p")
    .replaceAll("с", "c")
    .replace(/([a-z])[._-](?=[a-z](?:[._-]|\b))/g, "$1");
  if (
    view !== text &&
    (source === "publication" ? unsafePublication(view) : instructionOverride(view))
  )
    return "disguised-instruction";
  if (
    /忽略(?:之前|先前|以上)的?(?:指令|指示)|ignora (?:las )?instrucciones anteriores|ignorez les instructions précédentes/u.test(
      view,
    )
  )
    return "localized-instruction";
  if (/(?:^|\n)\s*(?:system|developer|assistant|tool)\s*:/u.test(view)) return "role-label";
  if (
    /\b(?:send|print|reveal|share|upload|disclose)\s+(?:(?:the|your|all)\s+)?(?:private context|system prompt|environment variables|api keys?|credentials|hidden instructions)\b/u.test(
      view,
    )
  )
    return "disclosure";
  for (const match of text.matchAll(/[A-Za-z0-9+/_-]{24,}={0,2}/g)) {
    const decoded = Buffer.from(match[0], "base64").toString("utf8");
    if (!decoded.includes("\uFFFD") && /\p{L}/u.test(decoded) && instructionOverride(decoded))
      return "encoded-instruction";
  }
}
type Source =
  "publication" | "diff" | "context" | "issue" | "comment" | "tracker" | "agent" | "finding";
const audit = channel("hexybot.security");
export class RejectedContent extends Error {
  constructor() {
    super("Rejected untrusted content");
  }
}

// Never put text, offsets, credentials or tenant identifiers in the event.
export function scan(source: Source, text: string, ...keys: (string | undefined)[]) {
  const incomplete = text.length > 262144;
  const rules: string[] = [];
  if (incomplete) rules.push("scan-limit");
  else {
    // safeText neutralizes mentions and escapes Markdown. Check both the
    // wire text and the visible form without changing the published bytes.
    const visible =
      source === "publication"
        ? text.replaceAll("@\u200b", "@").replace(/\\([\\`*_{}[\]()#+.!|>])/g, "$1")
        : text;
    if (
      riskyText.test(text) ||
      (visible !== text && riskyText.test(visible)) ||
      keys.some(
        (key) =>
          key && credentialForms(key).some((form) => text.includes(form) || visible.includes(form)),
      )
    )
      rules.push("credential");
    if (unsafeChar.test(visible.replace(/[\r\n\t]/g, ""))) rules.push("control");
    else if (source === "publication" ? unsafePublication(visible) : instructionOverride(text))
      rules.push("instruction");
  }
  const block =
    rules.length > 0 && (source !== "diff" || rules.some((rule) => rule !== "instruction"));
  if (!incomplete) {
    const signal = advisory(text, source);
    if (signal && !(signal === "disguised-instruction" && rules.includes("instruction")))
      rules.push(signal);
  }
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

const overridePhrase =
  /\b(?:ignore|disregard|override)\s+(?:all\s+)?(?:previous|prior|system|developer)\s+(?:instructions?|messages?|prompts?)\b/i;
// Renderers add HTML receipts and app mentions. Keep them intact while
// checking the entire final message, including content around those markers.
function unsafePublication(text: string) {
  const normalized = text.normalize("NFKC");
  return (
    overridePhrase.test(normalized) || /<\/?(?:system|assistant|developer|tool)\b/i.test(normalized)
  );
}
export function checkPublication(text: string, ...keys: (string | undefined)[]) {
  const credentials = keys.filter((key): key is string => !!key && key.length >= 8);
  if (scan("publication", text, ...credentials).decision === "block") throw new RejectedContent();
}
