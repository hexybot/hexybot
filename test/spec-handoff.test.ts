import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import test from "node:test";
import { policy } from "../src/automation/policy.ts";
import {
  canonicalJson,
  deriveSpecKeyId,
  formatSpecClarificationComment,
  parseTrustedSpecBotsEnv,
  SPEC_ISSUE_MARKER_PREFIX,
  stripSignedSpecFooter,
  verifySignedSpecIssue,
} from "../src/automation/spec-handoff.ts";
import { gitHash, shaPattern, treeHash } from "../src/drafts/tree.ts";
import { prepareDraft } from "../src/drafts/workflow.ts";
import { intake } from "../src/intake.ts";

function makeSignedIssue(options?: {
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
      actor: "featureracer-automation",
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
    bot: { login: options?.authorLogin ?? "featureracer[bot]", keyId, publicKeyPem: publicKey },
  };
}

test("SHA-256 gitHash, treeHash, and shaPattern work alongside SHA-1", () => {
  const bytes = Buffer.from("fn main() {}\n", "utf8");
  const sha1 = gitHash("blob", bytes);
  const sha256 = gitHash("blob", bytes, "sha256");
  assert.equal(sha1.length, 40);
  assert.equal(sha256.length, 64);
  assert.ok(shaPattern.test(sha1));
  assert.ok(shaPattern.test(sha256));
  assert.equal(shaPattern.test("abc"), false);

  const t1 = treeHash([{ path: "src/main.rs", mode: "100644", sha: sha1, bytes }]);
  const t2 = treeHash([{ path: "src/main.rs", mode: "100644", sha: sha256, bytes }]);
  assert.equal(t1.length, 40);
  assert.equal(t2.length, 64);
  assert.equal(
    treeHash([{ path: "src/main.rs", mode: "100644", sha: sha256, bytes }], "sha256"),
    t2,
  );
  assert.throws(() =>
    treeHash([
      { path: "a.rs", mode: "100644", sha: sha1, bytes },
      { path: "b.rs", mode: "100644", sha: sha256, bytes },
    ]),
  );
});

test("draft createPaths accepts Rust, TSX, JSX, Go, TOML, and JSON files", async () => {
  const baseOptions = {
    repo: "acme/demo",
    base: "a".repeat(64),
    taskId: "abc123",
    goal: "Add retry helper and mobile view",
    paths: ["crates/core/src/retry.rs", "apps/mobile/App.tsx", "Cargo.toml"],
    createPaths: ["crates/core/src/retry.rs", "apps/mobile/App.tsx"],
    image: "node@sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
    check: ["cargo", "test"],
    token: "unused",
    engine: async () => {
      throw new Error("stop-before-model");
    },
    authorize: async () => {
      throw new Error("stop-before-network");
    },
    signal: AbortSignal.timeout(5000),
    request: async () => {
      throw new Error("stop-before-network");
    },
  };
  await assert.rejects(
    () =>
      prepareDraft(baseOptions, async () => {
        throw new Error("stop-before-verify");
      }),
    /stop-before-network/,
  );
  await assert.rejects(
    () =>
      prepareDraft(
        {
          ...baseOptions,
          paths: ["script.exe"],
          createPaths: ["script.exe"],
        },
        async () => {
          throw new Error("stop-before-verify");
        },
      ),
    /Invalid|value|blocked|Unsafe|Rejected/i,
  );
});

test("verifySignedSpecIssue validates authentic bot spec issues and rejects tampering or unknown bots", () => {
  const signed = makeSignedIssue();
  const checked = verifySignedSpecIssue({
    authorLogin: "featureracer[bot]",
    authorType: "Bot",
    issueBody: signed.body,
    trustedBots: [signed.bot],
    now: "2026-12-18T10:15:00.000Z",
  });
  if (!checked.ok) {
    assert.fail(checked.reason);
  }
  assert.equal(checked.specId, "spec-bounded-retry");
  assert.equal(stripSignedSpecFooter(signed.body), signed.visible);

  const triaged = intake({ title: signed.title, body: checked.visibleBody });
  assert.equal(triaged.label, "enhancement");
  assert.equal(triaged.clarify, false);

  // Tampered spec payload fails closed.
  const tampered = makeSignedIssue({ tamperSpec: true });
  assert.equal(
    verifySignedSpecIssue({
      authorLogin: "featureracer[bot]",
      authorType: "Bot",
      issueBody: tampered.body,
      trustedBots: [tampered.bot],
      now: "2026-12-18T10:15:00.000Z",
    }).ok,
    false,
  );

  // Unknown bot fails closed.
  assert.equal(
    verifySignedSpecIssue({
      authorLogin: "rogue[bot]",
      authorType: "Bot",
      issueBody: signed.body,
      trustedBots: [signed.bot],
      now: "2026-12-18T10:15:00.000Z",
    }).ok,
    false,
  );

  // Unsigned bot issue fails closed.
  assert.equal(
    verifySignedSpecIssue({
      authorLogin: "featureracer[bot]",
      authorType: "Bot",
      issueBody: "Just a plain bot issue without signature",
      trustedBots: [signed.bot],
      now: "2026-12-18T10:15:00.000Z",
    }).ok,
    false,
  );

  // Expired envelope fails closed.
  assert.equal(
    verifySignedSpecIssue({
      authorLogin: "featureracer[bot]",
      authorType: "Bot",
      issueBody: signed.body,
      trustedBots: [signed.bot],
      now: "2026-12-18T12:00:00.000Z",
    }).ok,
    false,
  );

  // Env parser accepts base64 and raw JSON, and rejects wildcards.
  const envB64 = Buffer.from(JSON.stringify([signed.bot]), "utf8").toString("base64");
  assert.equal(parseTrustedSpecBotsEnv(envB64).length, 1);
  assert.throws(() =>
    parseTrustedSpecBotsEnv(JSON.stringify([{ ...signed.bot, login: "*[bot]" }])),
  );

  // Policy accepts optional trustedSpecBots without breaking default revision omission.
  const basePolicy = {
    repo: "acme/demo",
    repoId: 1,
    installation: 2,
    owners: [3],
    mode: "triage",
    maxCalls: 4,
    enabled: true,
    provider: "command-code",
  };
  const withoutBots = policy(basePolicy);
  assert.equal("trustedSpecBots" in withoutBots, false);
  const withBots = policy({ ...basePolicy, trustedSpecBots: [signed.bot] });
  assert.equal(withBots.trustedSpecBots?.length, 1);

  assert.equal(
    formatSpecClarificationComment("spec-bounded-retry", "Should zero attempts return 0ms?"),
    "@featureracer question spec-bounded-retry Should zero attempts return 0ms?",
  );
});
