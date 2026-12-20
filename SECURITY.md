# Security reporting

Use [GitHub private vulnerability reporting](https://github.com/hexybot/hexybot/security/advisories/new) for a suspected security issue. Include the affected commit, a minimal synthetic reproduction, expected behavior and impact. Redact credentials, private repositories and personal information. If a secret has been exposed, revoke it immediately.

The [review preview](docs/review.md) is in development. Its filters cannot detect every secret. Use trusted private fixtures for initial trials. Reports about the default branch, CI, dependency chain, permission model and future release process are welcome.

Maintainers should acknowledge reports privately, reproduce with synthetic data, review the fix independently and coordinate disclosure with the reporter. Avoid copying private evidence to public issues, fixtures or CI logs.

## Untrusted model inputs

Diffs, tickets, reviewer messages, retrieved context, agent notes and model
outputs are untrusted. Review snapshots exclude recognized HexyBot policy
files, agent instructions (`AGENTS.md`, `CLAUDE.md`, `GEMINI.md` and `QWEN.md`),
CODEOWNERS and selected automation workflows
on both sides of a rename. Review these changes separately. Their proposed
contents never supply active policy. Other source code may contain malicious
instructions. Pattern checks can miss attacks and reject legitimate examples.

The host chooses credentials, permissions, target paths, check commands and
destinations. Structured model outputs are validated before use. Review
findings must cite allowed added lines. Unsafe guidance, including selected
command and instruction-override patterns, is rejected. Draft paths exclude
control files and publication requires independent verification. Never use
model output as proof of consent, approval, ownership or a successful check.
Protect workflow edits, restrict secrets to trusted environments and keep
untrusted code off privileged self-hosted runners.

## Security scan reports

The Node diagnostics channel `hexybot.security` publishes warnings and blocks
for scanned diffs, issue goals, comments, tracker text, retrieved context,
agent notes and review findings. Events contain only source category, rule IDs,
severity, coverage and decision. Subscribe in a trusted host process. HexyBot
does not persist these events. Inputs above 262,144 UTF-16 code units return
an incomplete block. Instruction patterns in diffs are advisory because
source code can contain legitimate examples. A scan cannot grant permission.

Review context reports `rejected` when filtering leaves a source without
usable content, separately from transport failures and lookup limits.
Other valid results can still be used.

### Advisory signals and credential echoes

Selected confusable letters, split words, role labels, disclosure requests,
Chinese, French and Spanish overrides and Base64 instruction text produce
warnings only. Detection uses a temporary view and leaves evidence intact.
These heuristics miss paraphrases and can flag legitimate examples.

For known credentials, connectors also redact form encoding and, for values
of at least eight characters, standard Base64 and unpadded Base64url.
Search and draft checks reject matching echoes. Arbitrary transformations
and fragments are outside this check. Keep provider credentials isolated.
