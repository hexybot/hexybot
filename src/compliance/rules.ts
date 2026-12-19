import type { Framework } from "./catalog.ts";

type Rule = {
  id: string;
  severity: "high" | "medium";
  mapping: Partial<Record<Framework, string>>;
  scope: "code" | "docs" | "both";
  pattern: RegExp;
  evidence: string;
  fix: string;
  verify: string;
};

const logging = {
  SOC2: "CC6",
  ISO27001: "A.8.15",
  "NIST-800-53": "AU-3",
  "OWASP-ASVS": "V16",
};
const transport = {
  SOC2: "CC6.7",
  ISO27001: "A.8.24",
  GDPR: "Art. 32",
  "PCI-DSS": "Req. 4",
  HIPAA: "164.312(e)",
  "NIST-800-53": "SC-8",
  "OWASP-ASVS": "V12",
};
// Match direct field arguments only. A field inside a redaction call is not
// evidence that its raw value reaches the logger.
function logged(field: string) {
  const direct = String.raw`(?:[\w$]+\.)*(?:${field})`;
  const objectField = String.raw`(?:(?:["'][\w$]+["']|[\w$]+)\s*:\s*)?${direct}\s*[,}]`;
  // Restrict the match to one flat object argument and simple preceding values.
  const preceding = String.raw`(?:(?:["'][\w$]+["']|[\w$]+)(?:\s*:\s*(?:[\w$.]+|["'][^"'\n]{0,80}["']))?\s*,\s*){0,12}`;
  return new RegExp(
    String.raw`\b(?:console|log|logger|logging)\.(?:log|info|debug|warn|error|trace)\(\s*(?:["'][^"'\n]{0,80}["']\s*,\s*)?(?:${direct}\s*[,)]|\{\s*${preceding}${objectField})`,
    "i",
  );
}
export const rules: Rule[] = [
  {
    id: "payment-log",
    severity: "high",
    scope: "both",
    mapping: { "PCI-DSS": "Req. 3" },
    pattern: logged("cvv2?|cvc2?|cardNumber|card_number|pan|securityCode"),
    evidence:
      "A payment field goes directly to a logger. Logs may retain card data beyond authorization.",
    fix: "Omit verification codes and use a payment reference instead of the card number.",
    verify:
      "Capture success and failure logs with a synthetic card and assert the fields are absent.",
  },
  {
    id: "personal-log",
    severity: "medium",
    scope: "both",
    mapping: { GDPR: "Art. 5(1)(c)" },
    pattern: logged("email|emailAddress|phoneNumber|dateOfBirth|homeAddress"),
    evidence:
      "A personal field goes directly to a logger, creating another copy of the identifier.",
    fix: "Confirm the purpose and remove the field or replace it with a scoped event ID.",
    verify: "Assert the test user's identifying fields are absent from captured logs.",
  },
  {
    id: "health-log",
    severity: "high",
    scope: "both",
    mapping: { HIPAA: "164.312(a)" },
    pattern: logged("diagnosis|medicalRecordNumber|patientName|patientId|patient_id|patientRecord"),
    evidence:
      "A clinical field or patient identifier goes directly to a logger and may reach additional readers.",
    fix: "Log an event reference and keep clinical details in the authorized record.",
    verify: "Test error logging with a synthetic record and inspect captured fields.",
  },
  {
    id: "credential-log",
    severity: "high",
    scope: "both",
    mapping: { ...logging, "PCI-DSS": "Req. 8", HIPAA: "164.312(d)", GDPR: "Art. 32" },
    pattern: logged(
      "password|passwd|accessToken|access_token|refreshToken|authorization|apiKey|api_key",
    ),
    evidence:
      "A credential field goes directly to a logger. Log access could enable account access.",
    fix: "Remove credential values and log only the result and correlation ID.",
    verify: "Assert captured logs exclude synthetic credentials on both success and failure.",
  },
  {
    id: "tls-verification",
    severity: "high",
    scope: "both",
    mapping: transport,
    pattern:
      /\b(?:rejectUnauthorized|verify_ssl|verify_peer|verifyPeer|ssl_verify)\b["']?\s*[:=]\s*(?:false|False|0)\b|\bInsecureSkipVerify\s*:\s*true\b|\brequests\.(?:get|put|post|request|delete)\([^)]{0,300}\bverify\s*=\s*False\b/,
    evidence:
      "The example or configuration disables peer verification, which can allow an unintended endpoint.",
    fix: "Enable certificate verification and configure the expected trust store.",
    verify: "Confirm the client rejects a test endpoint with an untrusted certificate.",
  },
  {
    id: "audit-disabled",
    severity: "high",
    scope: "both",
    mapping: {
      SOC2: "CC7.2",
      ISO27001: "A.8.15",
      HIPAA: "164.312(b)",
      "PCI-DSS": "Req. 10",
      "NIST-800-53": "AU-12",
      "OWASP-ASVS": "V16",
    },
    pattern:
      /\b(?:auditLogging|audit_logging|enableAuditLogs|audit_enabled|auditLogEnabled)\b["']?\s*[:=]\s*(?:false|off|0)\b/i,
    evidence: "An audit logging switch is off. Privileged actions may lose their event trail.",
    fix: "Enable audit logging for the affected runtime or document the test-only scope.",
    verify: "Exercise a denied operation and check the recorded actor, action and outcome.",
  },
  {
    id: "public-storage",
    severity: "high",
    scope: "both",
    mapping: {
      SOC2: "CC6.1",
      ISO27001: "A.8.3",
      "NIST-800-53": "AC-3",
      HIPAA: "164.312(a)",
      GDPR: "Art. 25",
      "OWASP-ASVS": "V8",
    },
    pattern: /\b(?:acl|accessControl)\b["']?\s*[:=]\s*["']public-read(?:-write)?["']/i,
    evidence:
      "An object or bucket grants public access. Confirm its contents are intended for anonymous readers.",
    fix: "Default to private access and grant only required principals access to specific objects.",
    verify: "Test anonymous and authorized reads against the intended access matrix.",
  },
  {
    id: "retention-doc",
    severity: "medium",
    scope: "docs",
    mapping: { GDPR: "Art. 5(1)(e)", ISO27001: "A.8.10" },
    pattern:
      /^\s*(?:[-*] )?(?:we|the (?:service|application|system)) (?:store|keep|retain) (?:all )?(?:personal|customer|user|patient) (?:data|records|logs) (?:forever|indefinitely)\b/i,
    evidence:
      "The documentation describes indefinite retention. It gives no end condition in this statement.",
    fix: "Document the purpose, retention boundary and deletion behaviour for this record type.",
    verify: "Compare the documented period with the expiry job and its boundary tests.",
  },
  {
    id: "shared-account-doc",
    severity: "medium",
    scope: "docs",
    mapping: {
      SOC2: "CC6.1",
      ISO27001: "A.5.16",
      HIPAA: "164.312(a)(2)(i)",
      "PCI-DSS": "Req. 8",
      "NIST-800-53": "IA-2",
    },
    pattern:
      /^\s*(?:[-*] )?(?:use|share|log in with) (?:the |a )?shared (?:admin|administrator|root) (?:account|login|credentials)\b/i,
    evidence: "Setup instructions recommend shared privileged access, obscuring attribution.",
    fix: "Document individual identities, role grants and any bounded emergency path.",
    verify: "Check the example workflow preserves a distinct actor in audit events.",
  },
  {
    id: "insecure-dependency",
    severity: "high",
    scope: "code",
    mapping: { ...transport, ISO27001: "A.8.26", SOC2: "CC8.1", "NIST-800-53": "SI-7" },
    pattern: /^\s*["'][@\w./-]+["']\s*:\s*["'](?:git\+)?http:\/\/[^"'\s]+["']/i,
    evidence:
      "A package manifest points at an unencrypted dependency source. Downloads may be substituted.",
    fix: "Use a verified HTTPS source and pin the expected artifact.",
    verify: "Regenerate the lockfile and verify the source and integrity entry.",
  },
];
