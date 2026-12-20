import { createHash, createPublicKey, verify } from "node:crypto";
import { appSlug } from "../app-identity.ts";
import { instructionOverride, riskyText, unsafeChar } from "../core.ts";
import { object, requireValue as ok, positiveId, sameName } from "../github/rest.ts";

export const SPEC_ISSUE_MARKER_PREFIX = "<!-- signed-spec-v1:";
// The publisher namespace is descriptive. Only the configured author and key
// authenticate a handoff. Accept exactly one footer at the end of the body.
const footer = /(?:^|\n)<!-- [a-z0-9][a-z0-9-]{0,62}-spec-v1:([A-Za-z0-9_-]+) -->\s*$/;

export type TrustedSpecBot = {
  login: string;
  keyId: string;
  publicKeyPem: string;
  allowedSourceModes?: string[];
  questionMention?: string;
};

const KEY_ID_RE = /^ed25519:[0-9a-f]{16}$/;
const BOT_LOGIN_RE = /^[a-z0-9][a-z0-9._-]*(?:\[bot\])?$/i;
const SPEC_ID_RE = /^[a-z0-9][a-z0-9-]{2,63}$/;

function validMention(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^@[a-z0-9][a-z0-9-]{0,38}$/i.test(value) &&
    !sameName(value, `@${appSlug}`) &&
    !sameName(value, "@github-actions")
  );
}

export function canonicalJson(value: unknown): string {
  if (value === null) return "null";
  if (typeof value === "boolean") return value ? "true" : "false";
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      throw new TypeError("Cannot canonicalize non-finite number.");
    }
    return JSON.stringify(Object.is(value, -0) ? 0 : value);
  }
  if (typeof value === "string") return JSON.stringify(value);
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item === undefined ? null : item)).join(",")}]`;
  }
  if (typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
  }
  throw new TypeError(`Unsupported value type for canonicalJson: ${typeof value}`);
}

function sha256Hex(input: string | Uint8Array): string {
  return createHash("sha256").update(input).digest("hex");
}

export function deriveSpecKeyId(publicKeyPem: string): string {
  const key = createPublicKey(publicKeyPem);
  ok(key.asymmetricKeyType === "ed25519");
  const der = key.export({ type: "spki", format: "der" });
  return `ed25519:${sha256Hex(der).slice(0, 16)}`;
}

export function trustedSpecBots(input: unknown): TrustedSpecBot[] {
  ok(Array.isArray(input) && input.length <= 10);
  const seen = new Set<string>();
  const bots: TrustedSpecBot[] = [];
  for (const raw of input) {
    const item = object(raw);
    ok(
      typeof item.login === "string" &&
        !item.login.includes("*") &&
        BOT_LOGIN_RE.test(item.login) &&
        !seen.has(item.login.toLowerCase()) &&
        (item.questionMention === undefined || validMention(item.questionMention)) &&
        typeof item.keyId === "string" &&
        KEY_ID_RE.test(item.keyId) &&
        typeof item.publicKeyPem === "string" &&
        item.publicKeyPem.includes("BEGIN PUBLIC KEY"),
    );
    const derived = deriveSpecKeyId(item.publicKeyPem);
    ok(derived === item.keyId);
    let allowedSourceModes: string[] | undefined;
    if (item.allowedSourceModes !== undefined) {
      ok(
        Array.isArray(item.allowedSourceModes) &&
          item.allowedSourceModes.length <= 10 &&
          item.allowedSourceModes.every(
            (m) => typeof m === "string" && m.length > 0 && m.length <= 64,
          ),
      );
      allowedSourceModes = [...item.allowedSourceModes];
    }
    seen.add(item.login.toLowerCase());
    bots.push({
      login: item.login,
      keyId: item.keyId,
      publicKeyPem: item.publicKeyPem,
      ...(item.questionMention ? { questionMention: item.questionMention } : {}),
      ...(allowedSourceModes ? { allowedSourceModes } : {}),
    });
  }
  return bots;
}

export function parseTrustedSpecBotsEnv(raw: string): TrustedSpecBot[] {
  const trimmed = raw.trim();
  const jsonText = trimmed.startsWith("[")
    ? trimmed
    : Buffer.from(trimmed.replace(/\s+/g, ""), "base64").toString("utf8");
  return trustedSpecBots(JSON.parse(jsonText));
}

export function stripSignedSpecFooter(body: string): string {
  const match = footer.exec(body);
  return match ? body.slice(0, match.index).trimEnd() : body;
}

export function signedSpec(issue: Record<string, unknown>, bots: readonly TrustedSpecBot[] = []) {
  if (typeof issue.body !== "string" || !footer.test(issue.body)) return;
  const author = object(issue.user);
  ok(positiveId(author.id) && author.type === "Bot" && typeof author.login === "string");
  const result = verifySignedSpecIssue({
    authorLogin: author.login,
    authorType: author.type,
    issueBody: issue.body,
    trustedBots: bots,
  });
  ok(result.ok);
  return { ...result, authorId: author.id };
}

export function verifySignedSpecIssue(input: {
  authorLogin: string;
  authorType: string;
  issueBody: string;
  trustedBots: readonly TrustedSpecBot[];
  now?: string | number;
}):
  | {
      ok: true;
      handoffId: string;
      specId: string;
      keyId: string;
      specDigest: string;
      visibleBody: string;
      questionMention?: string;
    }
  | { ok: false; reason: string } {
  if (input.authorType !== "Bot") {
    return { ok: false, reason: "Author type must be Bot." };
  }
  const bot = input.trustedBots.find((entry) => sameName(input.authorLogin, entry.login));
  if (!bot) {
    return { ok: false, reason: `Untrusted spec bot "${input.authorLogin}".` };
  }

  const encoded = footer.exec(input.issueBody)?.[1];
  if (!encoded) {
    return { ok: false, reason: "Missing or invalid signed spec footer." };
  }

  let handoff: Record<string, unknown>;
  try {
    const parsed = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8")) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return { ok: false, reason: "Envelope must be a JSON object." };
    }
    handoff = parsed as Record<string, unknown>;
  } catch {
    return { ok: false, reason: "Malformed JSON envelope." };
  }

  const {
    schemaVersion,
    handoffId,
    issuedAt,
    expiresAt,
    policyDigest,
    specDigest,
    payloadDigest,
    keyId,
    algorithm,
    signature,
    approval,
    spec,
  } = handoff;

  if (
    schemaVersion !== "1.0.0" ||
    algorithm !== "ed25519" ||
    typeof handoffId !== "string" ||
    !handoffId ||
    typeof issuedAt !== "string" ||
    typeof expiresAt !== "string" ||
    typeof policyDigest !== "string" ||
    !/^[0-9a-f]{64}$/.test(policyDigest) ||
    typeof specDigest !== "string" ||
    !/^[0-9a-f]{64}$/.test(specDigest) ||
    typeof payloadDigest !== "string" ||
    !/^[0-9a-f]{64}$/.test(payloadDigest) ||
    typeof keyId !== "string" ||
    keyId !== bot.keyId ||
    typeof signature !== "string" ||
    !/^[A-Za-z0-9_-]+$/.test(signature) ||
    !approval ||
    typeof approval !== "object" ||
    Array.isArray(approval) ||
    !spec ||
    typeof spec !== "object" ||
    Array.isArray(spec)
  ) {
    return { ok: false, reason: "Envelope failed structural or keyId checks." };
  }

  let derivedKeyId: string;
  try {
    derivedKeyId = deriveSpecKeyId(bot.publicKeyPem);
  } catch {
    return { ok: false, reason: "Invalid bot public key." };
  }
  if (derivedKeyId !== bot.keyId) {
    return { ok: false, reason: "Configured bot keyId does not match public key." };
  }

  const nowMs =
    typeof input.now === "number"
      ? input.now
      : typeof input.now === "string"
        ? Date.parse(input.now)
        : Date.now();
  const issuedMs = Date.parse(issuedAt);
  const expiresMs = Date.parse(expiresAt);
  if (Number.isNaN(nowMs) || Number.isNaN(issuedMs) || Number.isNaN(expiresMs)) {
    return { ok: false, reason: "Invalid envelope timestamps." };
  }
  if (nowMs < issuedMs || nowMs >= expiresMs) {
    return { ok: false, reason: "Signed spec envelope outside validity window." };
  }

  const specObj = spec as Record<string, unknown>;
  if (typeof specObj.specId !== "string" || !SPEC_ID_RE.test(specObj.specId)) {
    return { ok: false, reason: "Invalid specId." };
  }
  const modes = bot.allowedSourceModes;
  if (modes) {
    const refs = specObj.provenanceRefs ?? [];
    if (
      !Array.isArray(refs) ||
      ![specObj.provenanceRef, ...refs].every(
        (ref) => ref && typeof ref.sourceKind === "string" && modes.includes(ref.sourceKind),
      )
    ) {
      return { ok: false, reason: "Unapproved source mode." };
    }
  }

  let actualSpecDigest: string;
  let actualPayloadDigest: string;
  let unsignedCanonical: string;
  try {
    actualSpecDigest = sha256Hex(canonicalJson(spec));
    const unsignedEnvelope = {
      schemaVersion,
      handoffId,
      issuedAt,
      expiresAt,
      policyDigest,
      specDigest,
      keyId,
      algorithm,
      approval,
      spec,
    };
    unsignedCanonical = canonicalJson(unsignedEnvelope);
    actualPayloadDigest = sha256Hex(unsignedCanonical);
  } catch {
    return { ok: false, reason: "Canonicalization failed." };
  }

  if (actualSpecDigest !== specDigest) {
    return { ok: false, reason: "specDigest mismatch." };
  }
  if (actualPayloadDigest !== payloadDigest) {
    return { ok: false, reason: "payloadDigest mismatch." };
  }

  let sigOk = false;
  try {
    sigOk = verify(
      null,
      Buffer.from(unsignedCanonical, "utf8"),
      bot.publicKeyPem,
      Buffer.from(signature, "base64url"),
    );
  } catch {
    sigOk = false;
  }
  if (!sigOk) {
    return { ok: false, reason: "Ed25519 signature verification failed." };
  }

  const visibleBody = stripSignedSpecFooter(input.issueBody);
  if (
    riskyText.test(visibleBody) ||
    instructionOverride(visibleBody) ||
    unsafeChar.test(visibleBody.replace(/[\r\n\t]/g, ""))
  ) {
    return { ok: false, reason: "Visible issue body failed safety checks." };
  }

  return {
    ok: true,
    handoffId,
    specId: specObj.specId,
    keyId,
    specDigest,
    visibleBody,
    ...(bot.questionMention ? { questionMention: bot.questionMention } : {}),
  };
}

export function formatSpecClarificationComment(
  specId: string,
  question: string,
  mention: string,
): string {
  ok(SPEC_ID_RE.test(specId) && validMention(mention));
  const cleaned = question.replace(/\s+/g, " ").trim().slice(0, 900);
  ok(
    cleaned.length > 0 &&
      !unsafeChar.test(cleaned) &&
      !riskyText.test(cleaned) &&
      !instructionOverride(cleaned) &&
      !/[<>@]/.test(cleaned),
  );
  return `${mention} question ${specId} ${cleaned}`;
}
