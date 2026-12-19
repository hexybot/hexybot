# Review code and documentation against compliance controls

Copy [the example](../examples/compliance.json) to `.hexybot/config.json` in a repository that needs compliance reviews. Select the applicable frameworks and merge the configuration through the same protected review process you use for workflows. Omit the section or set `enabled` to false to disable it. Other proposed fields in the shared config have their own rollout.

| ID            | Built-in review skill | Code and documentation guidance                                                                                                                                                                                                               |
| ------------- | --------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `SOC2`        | `soc2`                | Trace role and tenant checks, audit events and regression tests to the documented access model. [AICPA Trust Services Criteria](https://www.aicpa-cima.com/resources/download/2017-trust-services-criteria-with-revised-points-of-focus-2022) |
| `ISO27001`    | `iso27001`            | Compare least privilege, secure defaults and logging with setup instructions and failure paths. [ISO/IEC 27001:2022](https://www.iso.org/standard/27001)                                                                                      |
| `GDPR`        | `gdpr`                | Trace personal fields into logs, exports and caches. Compare deletion and retention in code and docs. [EU 2016/679](https://eur-lex.europa.eu/eli/reg/2016/679/oj/eng/)                                                                       |
| `PCI-DSS`     | `pci-dss`             | Inspect payment samples, capture paths, display masking and certificate verification. [PCI DSS 4.0.1](https://blog.pcisecuritystandards.org/just-published-pci-dss-v4-0-1)                                                                    |
| `HIPAA`       | `hipaa`               | Compare roles and sample exports with field filters, audit events and transmission settings. [HHS technical safeguards audit protocol](https://www.hhs.gov/hipaa/for-professionals/compliance-enforcement/audit/protocol/index.html)          |
| `NIST-800-53` | `nist-800-53`         | Check access enforcement, audit event fields and protected connections. [NIST SP 800-53 Rev. 5](https://csrc.nist.gov/pubs/sp/800/53/r5/upd1/final)                                                                                           |
| `OWASP-ASVS`  | `owasp-asvs`          | Follow inputs to authorization decisions, transport and error handling. Check examples against actual API responses. [ASVS 5.0.0](https://owasp.org/www-project-application-security-verification-standard/)                                  |

The release profiles add three built-in skills. `SLSA` selects `slsa` for build provenance, `SPDX` selects `spdx` for package inventories and `CycloneDX` selects `cyclonedx` for component inventories. These profiles provide code and documentation guidance. Enable the [release evidence check](release-evidence.md) separately for deterministic artifact verification.

Run `hexybot compliance list` for the versioned catalog, detailed guidance and the fixed rules with their control mappings. Teams can also select a named [review skill](knowledge.md#import-a-review-skill) independently. To add an internal control, use `custom` to map its ID to a catalog rule. One finding lists all its selected framework and internal control references.

## Review changes and proposals

Run `hexybot review --staged --dry-run --json` from the repository root. It reads configuration from committed HEAD. The preview includes the staged patch, so keep it private. The live staged reviewer also gives the model framework-specific guidance for eligible paths.

For GitHub reviews, use the example workflow pinned to a revision that includes this feature and set the repository Actions variable `HEXYBOT_COMPLIANCE=true`. The bot reads configuration at the protected base commit and independently recomputes fixed matches before publishing. Use CODEOWNERS and branch protection for configuration and workflow changes. The optional triage job needs read access to contents. With `featureRequests` enabled, the existing triage command can suggest code or documentation checks for a proposed change. Use `hexybot compliance plan` to print the same review criteria for design work. Approved hosted drafts use the framework guidance when `codeGeneration` is enabled. For gateway plans use the same opt-in environment variable in the trusted repository runtime.

A match shows a file and line, related controls, likely consequence, suggested fix and a way to verify it. The PR summary shows up to ten fixed matches, prioritising actionable and high-severity findings. Ordinary reviewer findings also go through the existing line validation. The scheduled and release commands use fixed checks without a model.

## Run a full repository audit

From a trusted checkout, run `hexybot compliance audit` to scan the committed tree against the configured fixed checks. It reads eligible code and documentation within the configured scope, reports omissions, and returns 3 for partial coverage. It makes no provider calls. Pass an absolute private journal path and the numeric owner/repository IDs to also keep the result in baseline history. Review signing, inventory, and test evidence separately with the [release commands](release-evidence.md).

## Keep the current result for main and open pull requests

Install the [status workflow](../examples/compliance-status.yml) on the protected default branch. GitHub uses the [repository default branch for `pull_request_target`](https://blog.github.com/changelog/2025-11-07-actions-pull_request_target-and-environment-branch-protections-changes/), including retargeting events. On public repositories, check your [Actions event policy](https://blog.github.com/changelog/2026-12-02-github-actions-will-block-pull-request-target-by-default-in-affected-public-repo/) for permission to use that event. Adjust its push filter if the default branch has a name other than `main`. Use a dedicated `hexybot-compliance` runner group restricted to this trusted workflow on the protected default branch. Keep this runner separate from jobs that execute candidate code.

Enroll the repository by numeric owner and repository IDs in `HEXYBOT_REPOSITORIES`. Set `HEXYBOT_COMPLIANCE=true` and enable compliance in the protected repository config. Set `HEXYBOT_COMPLIANCE_CLI` to the absolute path of an operator-installed HexyBot CLI build outside the checkout. Set `HEXYBOT_COMPLIANCE_JOURNAL` to an absolute SQLite path in a private operator directory outside the checkout. Use one database per tenant and keep the same journal available to every run for the repository. The runner needs Node 24 and Git. The workflow uses a read-only GitHub token and checks Git objects without checking out or executing PR code.

Run the workflow manually to audit the default branch and existing eligible open PRs. Default-branch pushes refresh those same scopes so open PRs pick up the new policy. GitHub's matrix limit allows up to 255 open PRs per reconciliation. For larger backlogs, dispatch a refresh for an individual PR number. Opening, updating or reopening a same-repository PR against the default branch refreshes its own result. A merge or close removes the PR's active record. Retargeting it away from the default branch removes it as well. The merged commit gets its own default-branch check. Branches without a PR receive coverage when opened as a PR. Git branches, baseline history, and verified release history are preserved.

Read the journal from the trusted runner with `hexybot compliance status /private/hexybot/history.sqlite 12/34`. Each active record contains the checked head, protected base, rule revision and timestamp. Completed scans also include coverage and finding counts. A policy-read error clears the old coverage and policy digest and records the error for a previously enrolled scope. A partial or failed scan replaces the older result. After the GitHub repository identity has been verified, an API outage records an error for the known scope and clears its earlier coverage. The stored refs are the last known refs for that attempt. Treat a result as stale when its head, protected base, or policy differs from the current target. If a ref changes during a check, rerun against the new refs. The workflow stores no results without opt-in. Removing the Actions opt-in stops future workflow runs. Existing audit records remain subject to operator retention.

## Keep an evidence history

Run these commands on a trusted checkout of the protected branch, using an absolute database path in a private directory outside the repository. Replace the numbers with the GitHub owner and repository IDs. The operator must verify that the checkout matches those IDs. Use a separate directory and database for each tenant.

```sh
hexybot compliance scan
hexybot compliance record /private/hexybot/history.sqlite 12/34
hexybot compliance due /private/hexybot/history.sqlite 12/34
hexybot compliance history /private/hexybot/history.sqlite 12/34
hexybot compliance portfolio /private/hexybot/history.sqlite 12/34 12/35
```

Schedule `due` on an existing private runner, for example with a daily timer. It records when the configured daily or weekly interval has elapsed or the policy changed. The journal keeps the latest 100 reports per repository with commit, rule version, control references, locations, coverage and finding status. It omits source and logs. The portfolio summarizes the latest report for each requested repository with the same owner ID. Diff results distinguish new, recurring and resolved matches. A partial scan cannot establish resolution. Paths and exception metadata remain private.

Set `include` and `exclude` to exact paths or directory prefixes ending in a slash. The scanner covers supported source, test, configuration and documentation files. It skips protected paths, generated directories, vendor code and lockfiles. It reports eligible files that could not be read and applies file, byte and finding limits. Dependency review includes unencrypted URLs in npm manifests. It makes no network lookups for package advisories.

To track an exception, add the finding's `fingerprint`, an `owner`, a `ticket` and an `expires` date in `YYYY-MM-DD` format to `exceptions`. The exemption applies to matching lines in the same file and expires at the start of that UTC date. Keep the approval and rationale on the linked ticket. Changing the matched line or rule version can require a new exception. Use the private report to check expiring and expired exceptions.

## Release evidence and gates

For signed provenance, software inventory and requirement-to-test links, see [Verify a release](release-evidence.md). Without a release policy, the following commands compare repository evidence only.

Run `hexybot compliance release BASE_SHA HEAD_SHA` with full commit IDs to compare trees under the same base policy. Save its JSON output in a private location for release evidence. The journal records scheduled and explicit baseline scans. `scan`, `release`, `record`, `history` and a due audit can print paths and exception metadata. Avoid sending their output to shared CI logs. `gate` prints counts and its decision. For enforcement, set the base policy to `review.mode: gate` and run `hexybot compliance gate BASE_SHA HEAD_SHA` with a trusted HexyBot build. A trusted CI workflow can require this command through existing branch protections. The command returns 2 for new high-severity fixed matches or expired high-severity exceptions, 3 for incomplete coverage and 1 for absent policy or invalid input. Advisory mode reports findings. Keep the CLI and workflow revision outside the candidate tree and use a trusted checkout with both Git objects available.

These checks support readiness reviews and evidence collection. They assess visible repository artifacts and heuristic signals. Formal certification, framework applicability and evidence outside the repository require independent assessment. Start with advisory mode on synthetic changes and confirm matches against your own control interpretation before requiring a gate.

## Enterprise rollout

A practical rollout enrolls one repository and compares reports against a known-good commit with seeded regressions. Next, review owners and exception expiry, then compare activity across repositories. Assign a maintainer to approve catalog updates and changes to control mappings. [Vanta custom frameworks](https://www.vanta.com/products/custom-frameworks) and [Drata controls and evidence](https://drata.com/products/compliance/controls-and-evidence) describe comparable cross-framework and evidence workflows.

Proposed follow-ups include centrally enforced framework minimums, signed control bundles, delegated policy administration, GRC evidence export and configurable retention. Each needs a separate authorization and tenant-isolation design.

See the [software and artifact assurance catalog proposal](compliance-roadmap.md) for additional profiles and their evidence requirements.
