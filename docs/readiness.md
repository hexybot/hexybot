# Private pilot readiness

Start in a disposable private repository. Select just that repository
when installing the App and [enroll its numeric owner and repository IDs](review.md#repository-enrollment).
Install only review initially. Give the model a separate budget-limited
credential and agree on what private data it may process. Keep PR code
and untrusted runners away from secrets. Publish the pinned Action
revision before attempting a remote install.

## P0 before using a real private repository

- Enforce [protected policy and workflow ownership](authority.md). Put
  credentials in environments restricted to the protected default branch.
  Configure each job consuming an environment secret to use that environment.
  Check that unrelated workflows cannot read these credentials.
- Run a same-repository review, a fork, an unenrolled repository, an edited
  command, a PR proposing policy changes and a mid-run revocation. Check
  for zero inference on rejected input and zero publication after revocation.
  Confirm one advisory review on the intended revision of the allowed PR.
- Exercise the [disposable pilot](review.md#disposable-github-api-pilot).
  Reconcile the private receipt with current GitHub state. Escalate ambiguous
  artifacts or interrupted runs for manual inspection. Preserve history.
  No cleanup by title, label or branch prefix alone.

## P1 before enabling writes beyond review

- Test [late reviews](scenarios.md#follow-another-reviewer) with duplicate,
  missing and out-of-order events. Verify the tracked PR resumes and another
  PR cannot request work. No runner should wait for a reviewer.
- Use [draft preflight](drafts.md) against the intended revision. Large
  trees, new files and failing baselines require separate support. Exercise
  offline verification on an isolated Docker host before enabling repairs.
- Prove takeover cancellation, branch protection, independent approval,
  stale-head rejection and ambiguous merge recovery in a disposable repo.
  Validate release dispatch against a harmless workflow. Keep production
  merge and release disabled until these gates pass.

## P2 before wider rollout

- Evaluate curated reminders against held-out reviews. Keep raw feedback
  private. Measure false positives, duplicate comments, cost and reviewer
  acceptance separately from deterministic fixture results.
- Expand direct CODEOWNERS support only with equivalent GitHub ownership
  checks. Add durable recovery for missed events and interrupted cleanup.
- Validate live provider and tracker contracts, external agent isolation,
  queue recovery, retention, tenant separation and operational alerts.
  Obtain license review before distribution.

The [roadmap](../ROADMAP.md) records earlier live pilots. They do not
validate the new authority rules or authorize installing them elsewhere.
