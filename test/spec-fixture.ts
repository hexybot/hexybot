import { createHash, generateKeyPairSync, sign } from "node:crypto";
import {
  canonicalJson,
  deriveSpecKeyId,
  SPEC_ISSUE_MARKER_PREFIX,
} from "../src/automation/spec-handoff.ts";

export function makeSignedIssue(options?: {
  authorLogin?: string;
  authorType?: string;
  tamperSpec?: boolean;
  issuedAt?: string;
  expiresAt?: string;
  overrideSignature?: string;
}) {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519", {
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });
  const keyId = deriveSpecKeyId(publicKey);
  const spec = {
    schemaVersion: "1.0.0",
    specId: "spec-bounded-retry",
    title: "Add bounded retry backoff helper",
    summary: "Provide deterministic retry delay calculation with upper bound.",
    behavioralRequirements: ["Cap exponential backoff at configured maximum duration."],
    acceptanceCriteria: ["Delays never exceed max duration and handle zero attempts."],
    nonGoals: ["No network transport changes."],
    targetModule: "crates/lhb-core/src/retry.rs",
    testContract: ["Unit tests verify zero, intermediate, and capped retry delays."],
    provenanceRef: {
      intelId: "intel-bounded-retry",
      intelDigest: "1".repeat(64),
      sourceKind: "internal_prd",
      synthesizedAt: "2026-12-18T10:00:00.000Z",
      promptDigest: "2".repeat(64),
    },
  };
  const issuedAt = options?.issuedAt ?? "2026-12-18T10:00:00.000Z";
  const expiresAt = options?.expiresAt ?? "2026-12-18T11:00:00.000Z";
  const specDigest = createHash("sha256").update(canonicalJson(spec)).digest("hex");
  const unsignedEnvelope = {
    schemaVersion: "1.0.0",
    handoffId: "handoff-spec-bounded-retry-12345678",
    issuedAt,
    expiresAt,
    policyDigest: "3".repeat(64),
    specDigest,
    keyId,
    algorithm: "ed25519",
    approval: {
      actor: "spec-source-automation",
      actorType: "Automation",
      approvedAt: issuedAt,
    },
    spec,
  };
  const payloadDigest = createHash("sha256").update(canonicalJson(unsignedEnvelope)).digest("hex");
  const signature =
    options?.overrideSignature ??
    sign(null, Buffer.from(canonicalJson(unsignedEnvelope), "utf8"), privateKey).toString(
      "base64url",
    );
  const envelopeSpec = options?.tamperSpec ? { ...spec, title: "Tampered feature title" } : spec;
  const fullEnvelope = { ...unsignedEnvelope, spec: envelopeSpec, payloadDigest, signature };
  const encoded = Buffer.from(canonicalJson(fullEnvelope), "utf8").toString("base64url");
  const visible = [
    "### What are you trying to get done?",
    spec.summary,
    "",
    "### What would success look like?",
    spec.acceptanceCriteria[0],
  ].join("\n");
  const body = `${visible}\n\n${SPEC_ISSUE_MARKER_PREFIX}${encoded} -->`;
  return {
    title: "[feature] Add bounded retry backoff helper",
    body,
    visible,
    bot: { login: options?.authorLogin ?? "spec-source[bot]", keyId, publicKeyPem: publicKey },
  };
}
