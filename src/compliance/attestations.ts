import { createHash, createPublicKey, type KeyObject, verify } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { object, requireValue as ok } from "../github/rest.ts";
import { strictJson } from "./index.ts";

const payloadType = "application/vnd.in-toto+json";
export const sha256 = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
function publicKey(pem: unknown) {
  ok(typeof pem === "string" && pem.startsWith("-----BEGIN PUBLIC KEY-----"));
  const key = createPublicKey(pem);
  ok(key.asymmetricKeyType === "ed25519");
  return key;
}
export function trustPolicy(bytes: Buffer) {
  const input = object(strictJson(bytes));
  const { source, builder, buildType, externalParameters, keys } = input;
  ok(Object.keys(input).length === 5);
  function uri(value: unknown) {
    ok(typeof value === "string" && /^(?:git\+)?https:\/\/[^\s@?#]{1,1024}$/.test(value));
    return value;
  }
  ok(object(externalParameters).source === source);
  const pins = object(keys);
  ok(Object.keys(pins).every((k) => ["provenance", "sbom", "tests"].includes(k)));
  return {
    digest: sha256(bytes),
    source: uri(source),
    builder: uri(builder),
    buildType: uri(buildType),
    externalParameters: object(externalParameters),
    keys: {
      provenance: publicKey(pins.provenance),
      sbom: publicKey(pins.sbom),
      tests: pins.tests === undefined ? undefined : publicKey(pins.tests),
    },
  };
}
export type Trust = ReturnType<typeof trustPolicy>;
export class EvidenceError extends Error {
  status: string;
  constructor(status: string, fix: string) {
    super(fix);
    this.status = status;
  }
}
function check(condition: unknown, status: string, fix: string): asserts condition {
  if (!condition) throw new EvidenceError(status, fix);
}
function decode(encoded: unknown) {
  ok(typeof encoded === "string" && encoded.length > 0);
  const bytes = Buffer.from(encoded, "base64");
  const base64 = bytes.toString("base64");
  ok(
    encoded === base64 ||
      encoded === bytes.toString("base64url") ||
      encoded === base64.replace(/=+$/, "") ||
      encoded === base64.replaceAll("+", "-").replaceAll("/", "_"),
  );
  return bytes;
}

// DSSE v1 authenticates the exact payload bytes and media type. Never trust a key
// or key ID supplied by the envelope. Require one signature for this profile.
export function authenticate(bytes: Buffer, key: KeyObject, artifact: string, expected: string) {
  const envelope = object(strictJson(bytes));
  ok(
    envelope.payloadType === payloadType &&
      Array.isArray(envelope.signatures) &&
      envelope.signatures.length === 1,
  );
  const payload = decode(envelope.payload);
  const signature = decode(object(envelope.signatures[0]).sig);
  const prefix = Buffer.from(`DSSEv1 ${payloadType.length} ${payloadType} ${payload.length} `);
  check(
    signature.length === 64 && verify(null, Buffer.concat([prefix, payload]), key, signature),
    "untrusted",
    "Obtain a statement signed by the pinned key for this evidence type.",
  );
  const statement = object(strictJson(payload));
  ok(statement._type === "https://in-toto.io/Statement/v1");
  check(
    isDeepStrictEqual(statement.subject, [{ name: artifact, digest: { sha256: expected } }]),
    "mismatch",
    "Sign one subject with the configured artifact name and the SHA-256 of the supplied bytes.",
  );
  return {
    type: statement.predicateType,
    predicate: object(statement.predicate),
    signer: sha256(key.export({ type: "spki", format: "der" })),
    statementDigest: sha256(payload),
  };
}
type Claim = ReturnType<typeof authenticate>;
function revision(values: unknown, source: string, commit: string) {
  ok(Array.isArray(values));
  const matches = values.map(object).filter((v) => v.uri === source);
  check(matches.length === 1, "mismatch", "Identify the expected source URI exactly once.");
  const digest = object(matches[0]?.digest);
  ok(
    typeof digest.gitCommit === "string" &&
      /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(digest.gitCommit),
  );
  check(
    digest.gitCommit === commit,
    "stale",
    "Regenerate the signed statement for this exact release commit.",
  );
}
export function provenance({ type, predicate }: Claim, trust: Trust, commit: string) {
  ok(type === "https://slsa.dev/provenance/v1");
  const definition = object(predicate.buildDefinition);
  check(
    object(object(predicate.runDetails).builder).id === trust.builder,
    "mismatch",
    "Rebuild with the pinned builder.",
  );
  check(
    definition.buildType === trust.buildType &&
      isDeepStrictEqual(definition.externalParameters, trust.externalParameters),
    "mismatch",
    "Check the expected build type and every external parameter against the trusted build configuration.",
  );
  revision(definition.resolvedDependencies, trust.source, commit);
  return {
    format: "SLSA provenance v1",
    builder: trust.builder,
    buildType: trust.buildType,
    source: trust.source,
    commit,
  };
}
export function testResults({ type, predicate }: Claim, trust: Trust, commit: string) {
  ok(type === "https://in-toto.io/attestation/test-result/v0.1");
  revision(predicate.configuration, trust.source, commit);
  const { result, passedTests, failedTests = [], warnedTests = [] } = predicate;
  ok(Array.isArray(failedTests) && Array.isArray(warnedTests));
  check(
    result === "PASSED" && !failedTests.length && !warnedTests.length,
    "failed",
    "Resolve failed or warned tests and sign a new result for this build.",
  );
  ok(
    Array.isArray(passedTests) &&
      passedTests.every((name) => typeof name === "string" && name.trim().length > 0),
  );
  return new Set<string>(passedTests);
}

function nonempty(value: unknown): asserts value is string {
  ok(
    typeof value === "string" &&
      value.trim() !== "" &&
      !/^(?:unknown|none|noassertion|todo|tbd|placeholder)$/i.test(value.trim()),
  );
}
function rootHash(values: unknown, spdx: boolean, expected: string) {
  ok(Array.isArray(values));
  const hashes = values
    .map(object)
    .filter((item) => (spdx ? item.algorithm === "SHA256" : item.alg === "SHA-256"));
  const digest = spdx ? hashes[0]?.checksumValue : hashes[0]?.content;
  check(
    hashes.length === 1 && typeof digest === "string" && digest.toLowerCase() === expected,
    "mismatch",
    "Generate one SHA-256 for the primary SBOM component or described package from these release bytes.",
  );
}

const componentTypes = new Set([
  "application",
  "framework",
  "library",
  "container",
  "platform",
  "operating-system",
  "device",
  "device-driver",
  "firmware",
  "file",
  "machine-learning-model",
  "data",
  "cryptographic-asset",
]);
export function inventory({ type, predicate: p }: Claim, expected: string, required?: string) {
  const isSPDX = type === "https://spdx.dev/Document" || type === "https://spdx.dev/Document/v2.3";
  ok(isSPDX || type === "https://cyclonedx.org/bom" || type === "https://cyclonedx.org/bom/v1.6");
  check(
    !required || required === (isSPDX ? "SPDX" : "CycloneDX"),
    "mismatch",
    "Generate the SBOM in the format selected by the protected release policy.",
  );
  const empty = "Include the packaged software inventory and the primary artifact checksum.";
  if (isSPDX) {
    ok(
      p.spdxVersion === "SPDX-2.3" &&
        p.SPDXID === "SPDXRef-DOCUMENT" &&
        p.dataLicense === "CC0-1.0",
    );
    nonempty(p.name);
    nonempty(p.documentNamespace);
    const { created, creators } = object(p.creationInfo);
    ok(
      typeof created === "string" &&
        Number.isFinite(Date.parse(created)) &&
        Array.isArray(creators) &&
        creators.length,
    );
    creators.forEach(nonempty);
    check(Array.isArray(p.packages) && p.packages.length, "missing-inventory", empty);
    const packages = p.packages.map(object);
    const ids = new Set<string>();
    for (const pkg of packages) {
      nonempty(pkg.name);
      const id = pkg.SPDXID;
      ok(
        typeof id === "string" &&
          /^SPDXRef-[a-zA-Z0-9.-]+$/.test(id) &&
          id !== p.SPDXID &&
          !ids.has(id),
      );
      ids.add(id);
      ok(typeof pkg.downloadLocation === "string" && pkg.downloadLocation.trim());
    }
    const { documentDescribes = [], relationships = [] } = p;
    ok(Array.isArray(documentDescribes) && Array.isArray(relationships));
    const primary = new Set(documentDescribes);
    for (const rel of relationships.map(object)) {
      if (rel.spdxElementId === p.SPDXID && rel.relationshipType === "DESCRIBES")
        primary.add(rel.relatedSpdxElement);
      if (rel.relatedSpdxElement === p.SPDXID && rel.relationshipType === "DESCRIBED_BY")
        primary.add(rel.spdxElementId);
    }
    const root = packages.find((pkg) => primary.has(pkg.SPDXID));
    check(
      primary.size === 1 && root,
      "mismatch",
      "Identify one described SPDX package for this artifact.",
    );
    rootHash(root.checksums, true, expected);
    return { format: "SPDX 2.3", inventory: packages.length };
  }
  ok(
    p.bomFormat === "CycloneDX" &&
      p.specVersion === "1.6" &&
      typeof p.version === "number" &&
      Number.isSafeInteger(p.version) &&
      p.version > 0,
  );
  const component = object(object(p.metadata).component);
  check(Array.isArray(p.components) && p.components.length, "missing-inventory", empty);
  for (const item of [component, ...p.components.map(object)]) {
    nonempty(item.name);
    ok(typeof item.type === "string" && componentTypes.has(item.type));
  }
  rootHash(component.hashes, false, expected);
  return { format: "CycloneDX 1.6", inventory: p.components.length };
}
