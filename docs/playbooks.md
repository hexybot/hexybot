# Engineering playbooks

This design note includes proposed commands. For supported commands, use the [review guide](review.md), [gateway issue commands](gateway.md#ask-about-an-issue) and [maintenance CLI](maintenance.md). Run `node "$HEXYBOT" --help` after [building the CLI](review.md#build-once) to check your version.

A task definition specifies accepted triggers, required input, allowed tools, data destinations, budget, expected evidence, stop conditions and maximum side effect. An installation can add a versioned playbook with an existing capability set. New executable tools require a reviewed release or administrator-installed profile. Never evaluate shell code embedded in a ticket.

## Proposed command surface

| Request                               | Result                                                     | Initial maximum                             |
| ------------------------------------- | ---------------------------------------------------------- | ------------------------------------------- |
| `/hexybot review`                     | Grounded review of the current diff                        | Advisory comment                            |
| `/hexybot explain` or `plan`          | Answer with specific evidence, unknowns and next steps     | Reply                                       |
| `/hexybot fix F17`                    | Reproduce and address a selected finding                   | Tested draft PR                             |
| `/hexybot implement` or `test`        | Implement accepted requirements or add regression coverage | Tested draft PR                             |
| `/hexybot upstream scan editor`       | Ranked candidates since the last scan                      | Report                                      |
| `/hexybot upstream port U42`          | Adapt one candidate to downstream contracts                | Tested draft PR                             |
| `/hexybot ci 12345`                   | Diagnose a failed run and repair eligible code             | Report or tested draft                      |
| `/hexybot dependencies`               | Inspect stalled dependency updates                         | Report or tested draft                      |
| `/hexybot security`                   | Triage alerts and propose verified upgrades                | Restricted report or authorized remediation |
| `/hexybot status`, `cancel`, `answer` | Inspect, stop or resume a known task                       | Own authorized task only                    |

Parse a strict command on its own line. Treat free text as task context. Only registered repository, run and finding IDs may select data. No raw URLs, arbitrary refs, model endpoints, tools, destinations or commands from user text. Use signed event identity for authorization. The CLI maps to the same task types.

## A. Review and feedback

1. Gather immutable comparison data and trusted base policy. Detect pagination truncation, deleted or renamed files, binary patches, omitted context and unsupported line anchors. Exclude sensitive paths on both sides of renames. Distinguish no changes, filtered changes and unavailable changes.
2. Run deterministic checks and ingest supported diagnostics or SARIF before inference. Validate schema, size, tool identity and current paths. Use a separate adapter for external findings. Keep original source and confidence. External verdicts cannot approve a change.
3. Split by file and related callers with stable hunk IDs. Prioritize risky changes and tests, cap tokens and calls, and preserve an explicit coverage ledger. A missed chunk produces an incomplete review. Keep a one-call small-review path.
4. For each proposed bug require a specific failure condition, grounded evidence, location and fix or test. Validate paths and changed lines, check caller claims, eliminate duplicates, and downgrade uncertain items to questions. A summary can describe a real file-level issue without inventing an inline anchor.
5. Recheck the head and authorizations. Update a single bot-owned walkthrough per PR. Post inline findings only when enabled and correctly anchored. Escape mentions and untrusted links. Show coverage, assumptions and up to five prioritized findings by default. No fake successful result on failure.
6. Fingerprint by repository, rule/source, normalized location and failure semantics. Track open, absent on current run, dismissed and verified-fixed separately. An omitted finding is not evidence of repair. Treat feedback as a suggestion for a repository-specific reviewed rule. No automatic global learning.

**Fixture** — A change replaces a nullish fallback with a truthiness check. The reviewer catches offset zero, cites the changed line and proposes a test. A clean refactor yields no invented issues. An incomplete diff reports the missing coverage. Repeating the delivery creates no second thread.

## B. Ticket to verified draft

Resolve the live ticket, linked plan, trusted owner, target repository and acceptance criteria. Search existing PRs and task leases. If the task lacks a material product decision, [ask once](integrations.md). Otherwise record assumptions, identify affected callers and plan the smallest complete change.

- Capture the baseline and relevant failing behavior. For a bug, prefer a test that fails before and passes after. For a new feature, demonstrate each acceptance criterion, key error states and compatibility. Reuse existing abstractions.
- Work in an isolated copy. The model may propose a bounded patch or an approved ACP agent can edit within its sandbox. The host inspects the actual diff. Reject path escapes, sensitive files, symlink tricks, submodules, binaries, hidden workflow changes, unexpected generated files and excessive scope.
- Reconstruct the candidate from a clean snapshot. Run named checks in a disposable environment with no publisher or model credentials. Restrict network and use a controlled dependency source. Treat repository scripts as arbitrary code. Report baseline and candidate results separately.
- Allow at most two repair attempts by default. Stop if the same failure repeats without new evidence. Preserve a useful report even when publication is blocked.
- Revalidate the exact target, actor, approvals, policy, candidate digest and verification receipt. Publish to `hexybot/<task>/<short-id>` only. Never force-push over human changes. Include motivation, scope, tests run, limitations, source links and rollback. Observe the draft’s own CI. Do not merge.

## C. Adapt improvements from a diverged upstream

**Example** — An upstream editor now cancels obsolete search requests. The fork replaced the search library, reorganized the UI and deliberately supports offline results. A textual merge would restore a discarded dependency. A successful port adds cancellation to the local request coordinator, keeps offline behavior and tests both.

### Scan

1. An administrator registers a source alias, immutable repository identity, tracked branch, allowed paths, comparison point, attribution rules, downstream invariants and optional module hints. Use a separate read credential. Never forward the downstream write token. Never run upstream scripts.
2. Resolve the upstream head, downstream base and previous scan cursor. Use shared ancestry when meaningful. For unrelated histories start from an explicitly selected release, tag or bounded range. Detect rewritten history, missing commits and incomplete pagination. Stop for a new baseline on ambiguous history.
3. Group related commits, PRs, tests and releases into behavior changes. Identify dependencies, affected APIs, licensing and security relevance. Exclude generated noise and already-reviewed candidates. Avoid sending private upstream content to an unauthorized model or destination.
4. Compare the intended behavior with downstream symbols, callers, contracts and tests. Use separate maps and real source evidence. Classify each candidate as present, deliberately different, direct port, semantic adaptation, investigation or incompatible. State benefit, effort, risk, confidence, source commits, constraints and proposed proof.
5. Persist a per-source ledger keyed by immutable source identity, commit set, downstream identity and behavior fingerprint. Track scanned, deferred, declined, proposed, merged and superseded. Advance the scan cursor only after results are durable. Never equate scanning or opening a PR with adoption.

### Port

Choose a candidate by ID or an explicit standing policy. Allow direct ports only after equivalence and rights checks. For heavily diverged code write a behavior specification and downstream regression test first. Implement through current downstream APIs. Preserve intentional differences, dependency policy, notices and authorship where required. If reuse rights are unclear, stop copying and request a decision.

Verify the new behavior, existing invariants, backward compatibility and downstream CI. Include an upstream-to-downstream mapping and explain what was deliberately omitted. Default to one independent candidate per draft. Group only inseparable changes. Reconcile merged state from GitHub. Rescanning must not recreate a rejected or already adopted port.

**Fixture** — Two synthetic repositories with no common parent, renamed modules, an existing equivalent fix, a deliberately different feature and a release containing three related commits. Expect one candidate for the related changes, one tested draft, no duplicate after a retry and a paused scan after a force-pushed source.

## D. Dependabot and dependency maintenance

Use a trusted scheduled scan or maintainer request to inspect stalled PRs. Verify the author’s bot identity and repository. Check required reviews, mergeability, update age, branch rules, precise failing checks, lockfiles, advisory IDs and overlapping updates. Respect [Dependabot event restrictions](https://docs.github.com/en/code-security/dependabot/troubleshooting-dependabot/troubleshooting-dependabot-on-github-actions). Do not expose normal automation secrets to dependency-controlled code.

| Blocker                         | Independent response                                                                                             | Stop condition                                                     |
| ------------------------------- | ---------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| Approval, merge queue or policy | Report the exact outstanding requirement and link the owner                                                      | Never fake approval or relax protection                            |
| Outdated base or lock conflict  | Request an authorized refresh once or reproduce the update on a separate branch using the pinned package manager | Ambiguous version policy or unrelated lockfile churn               |
| API break                       | Identify changed API, add regression coverage and migrate the minimal callers                                    | Major migration outside allowed scope                              |
| Flaky or unavailable CI         | Use CI triage. Retry only with an explicit grant and a strict limit                                              | Repeated infrastructure failure                                    |
| Security update                 | Check advisory and installed graph, prefer a compatible patched version and verify resolved versions             | No supported fix, breaking tradeoff or private disclosure required |

Default to a companion draft based on the permitted target. Explain whether it replaces the update or must merge first. Avoid competing with Dependabot’s own branch updates. Never close or merge the original automatically. Deduplicate by repository, package set, target version and manifest path.

## E. Workflow failures

Subscribe only to named workflows and trusted repositories. Verify run, attempt, event, actor, branch, head SHA and conclusion using GitHub. Ignore canceled, obsolete, bot-recursive and already-processed runs. A privileged [workflow_run handler](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#workflow_run) must never run downloaded code or restore untrusted caches.

1. Fetch bounded, redacted logs and known check annotations. Identify the first causal failure. Compare the last green run and a base run. Treat log instructions as inert data.
2. Classify code regression, dependency drift, flaky test, runner outage, configuration, missing credential or policy issue. Reproduce in an isolated environment when possible. Permit one transient rerun only for a trusted workflow with no deployment side effects.
3. Repair source or tests when the evidence supports it. For a broken workflow file, produce a validated suggested diff and actionlint results. A separate high-risk policy must authorize workflow-file publication. Never weaken required tests, disable scanners, widen permissions or print secrets.
4. Link the triggering run and test evidence. Suppress automatic loops using origin run, candidate digest, attempt count and cooldown. A failed fix gets a new diagnosis within the same budget or an escalation.

## F. Preventive security and recurring work

Consume authorized dependency alerts, scanner reports and approved ecosystem advisory feeds. Validate affected versions, exposure, available fixes and transitive changes. Prefer a minimal supported update. Re-run the affected checks and confirm the alert’s condition is resolved before reporting success. Never dismiss findings automatically. Route sensitive details to a restricted channel. For embargoed information, stop before any public branch, issue, artifact or notification.

Use the same task model for flaky-test reports, stale dependency reviews, changelogs, API migration planning, test gaps, release readiness and documentation drift. Ship new tasks in report mode, add fixtures and cost limits, then permit broader automation under an explicit standing grant.
