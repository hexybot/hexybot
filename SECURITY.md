# Security reporting

Use [GitHub private vulnerability reporting](https://github.com/hexybot/hexybot/security/advisories/new) for a suspected security issue. Include the affected commit, a minimal synthetic reproduction, expected behavior and impact. Redact credentials, private repositories and personal information. If a secret has been exposed, revoke it immediately.

The [review preview](docs/review.md) is in development. Its filters cannot detect every secret. Use trusted private fixtures for initial trials. Reports about the default branch, CI, dependency chain, permission model and future release process are welcome.

Maintainers should acknowledge reports privately, reproduce with synthetic data, review the fix independently and coordinate disclosure with the reporter. Avoid copying private evidence to public issues, fixtures or CI logs.
