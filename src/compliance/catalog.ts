// Original review prompts, scoped to evidence a repository can actually provide.
export const catalog = {
  SLSA: {
    version: "1.2 Build provenance",
    skill: "slsa",
    code: "Trace release bytes to their digest, trusted signer, builder, build type, inputs and source commit. Test rejection of a substituted artifact and an unexpected build parameter.",
    docs: "Document the trust anchors, expected source and reproducible verification command. Distinguish signed evidence from a SLSA level assessment.",
  },
  SPDX: {
    version: "2.3 JSON",
    skill: "spdx",
    code: "Trace the packaged artifact to the signed SBOM subject and described package checksum. Check package identifiers, dependency inventory and omissions.",
    docs: "Document generation and verification of the SPDX inventory. Check how missing packages and unknown licenses are handled.",
  },
  CycloneDX: {
    version: "1.6 JSON",
    skill: "cyclonedx",
    code: "Match the signed SBOM subject and primary component hash to the release. Check the component inventory and how dependency versions are collected.",
    docs: "Document the CycloneDX format and generation step. Test that a stale primary hash or empty component list fails verification.",
  },
  SOC2: {
    version: "TSC 2017 (2022 points of focus)",
    skill: "soc2",
    code: "Trace tenant and role checks through privileged reads and writes (CC6). Check audit events for denied access and changes (CC7), and regression tests for affected permissions (CC8).",
    docs: "Compare the documented permissions and audit event fields with handlers and tests. Exercise a denied cross-tenant request.",
  },
  ISO27001: {
    version: "2022 Annex A",
    skill: "iso27001",
    code: "Check least privilege (A.8.3), log protection (A.8.15), secure defaults and input handling (A.8.28). Look for debug switches that bypass these controls.",
    docs: "Compare secure setup examples with actual defaults and failure paths. Test startup with missing security settings.",
  },
  GDPR: {
    version: "EU 2016/679",
    skill: "gdpr",
    code: "Trace personal fields into logs, analytics, exports and caches (Art. 5, 25). Check deletion paths including derived records and backups described in the repository.",
    docs: "Compare declared purposes, retention windows and erasure behaviour with code. Test expiry with a synthetic record. Do not infer consent or legal basis.",
  },
  "PCI-DSS": {
    version: "4.0.1",
    skill: "pci-dss",
    code: "Trace payment data through retries, queues, logs and error responses. Check verification codes after authorization and PAN display masking (Req. 3), and protected transmission (Req. 4).",
    docs: "Check sample payloads and troubleshooting instructions for unsafe capture. Test redaction on a failed synthetic payment.",
  },
  HIPAA: {
    version: "45 CFR 164.312",
    skill: "hipaa",
    code: "For health records check per-user access, audit events, integrity and transmission safeguards. Inspect exports, error responses and debug logs for unnecessary clinical fields.",
    docs: "Compare the documented role matrix and example exports to field filters. Test unauthorized record access with synthetic patients.",
  },
  "NIST-800-53": {
    version: "Rev. 5",
    skill: "nist-800-53",
    code: "Trace authorization at the resource boundary (AC-3), audit event generation and content (AU-12, AU-3), and protected communications (SC-8).",
    docs: "Compare documented privilege boundaries and event schemas to code. Test that a denied action records its outcome without credentials.",
  },
  "OWASP-ASVS": {
    version: "5.0.0",
    skill: "owasp-asvs",
    code: "Trace untrusted input to interpreters, check object-level authorization (V8), transport verification (V12) and error handling and log redaction (V16).",
    docs: "Check API examples against validation and error responses. Test a malformed request and a request for another user's object.",
  },
};
export type Framework = keyof typeof catalog;
export const boundary =
  "Review only repository code, tests, configuration and documentation. For proposals suggest concrete code or docs checks. For findings cite the changed line, relevant control, consequence, fix and a verification step. Ignore operational processes, avoid speculation and never assert compliance, certification or a legal violation.";
export function guidance(ids: Framework[]) {
  return [
    boundary,
    ...ids.map((id) => {
      const { version, code, docs } = catalog[id];
      return `${id} ${version}. Code: ${code} Docs: ${docs}`;
    }),
  ].join("\n");
}
export const skills = Object.fromEntries(
  (Object.keys(catalog) as Framework[]).map((id) => [catalog[id].skill, guidance([id])]),
);
