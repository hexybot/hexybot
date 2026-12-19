# Private pilot readiness

Start with [review only](review.md#install-in-a-github-repository) in a disposable private repository. [Check the pinned revision](review.md#check-the-workflow-version), [enroll the repository](review.md#repository-enrollment) and [grant review access](authority.md) for the test PR. Default comment publication uses the workflow token. If you choose App publication, install it only on the pilot repository.

Give the model a separate budget-limited credential and agree on what private data it may process. Keep PR code and untrusted runners away from secrets.

## Evidence from the isolated pilot

A private synthetic repository exercised five branch-restricted environments
with distinct test markers and one unrelated job without access. The pilot
verified API creation, readback, cleanup after failure and recovery from a
stale read. Duplicate tracked reads waited for CI. Untracked and stale heads
were rejected. One advisory was published after a simulated revocation was
cleared. The review used local phases, a deterministic engine and the pilot
user token. No private App credentials were installed.

The release verifier dispatched a permission-free workflow and confirmed
its run and commit. The reservation remains to prevent replay. No test PR
was merged. The private repository plan rejected branch protection. Keep
automated merging off. Separately, a live council on the published default
branch detected a synthetic regression. The offline Docker verifier ran
with a pinned image. A local external agent completed ACP initialization
but refused a new session during a gateway update pause.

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
- Use [draft preflight](drafts.md) against the intended revision. Check the
  larger full-tree budget and [approved exceptions](drafts.md#owner-approved-exceptions).
  Test the repository-specific verifier on an isolated Docker host.
- Prove takeover cancellation, branch protection, independent approval,
  stale-head rejection and ambiguous merge recovery in a disposable repo.
  Verify actual deployment health independently of dispatch. Keep production
  merge and release disabled until these gates pass.

## Proposed QA readiness checks

Use synthetic reports and fake providers to qualify each installed workflow.
For each case, record the approved reproduction, the revision under test,
the required checks and the next action if verification stops.

- **Code, API and state.** Reproduce the expected assertion failure, then
  verify that the candidate passes the assertion and ordinary checks.
- **Web design, layout and localization.** Assert user-visible behavior and
  pin viewport, locale and a reviewed baseline where comparison is needed.
- **Native behavior and device lifecycle.** Require an exact-build native
  job with an assertion on the affected device state or event sequence.
- **Data, performance and intermittent failures.** Use a versioned fixture,
  bounded workload or repeated test, with an explicit success threshold.
- **External providers and deployment configuration.** Test controlled
  failure and recovery with a fake provider. Require authorized
  target-environment evidence when the behavior depends on that environment.
- **Test harness and CI.** Verify a known-good case and a failing control
  to distinguish a product defect from a runner or fixture failure.

Try a stale approval, a missing or skipped required check, a report with
insufficient evidence and a conflicting owner. Verify that the bot asks for
the missing information or hands off to an operator. Use
[reviewed QA evidence](connectors.md#include-reviewed-qa-evidence) for context
and [workflow verification](sources.md#route-verification-to-different-machines)
for required checks. Treat a newly encountered bug type as a new qualification
case before enabling its automatic handoff.

## P2 before wider rollout

- Evaluate curated reminders against held-out reviews. Keep raw feedback
  private. Measure false positives, duplicate comments, cost and reviewer
  acceptance separately from deterministic fixture results.
- Validate [team membership and missed events](authority.md) under the
  installation's actual permissions. Exercise interrupted cleanup with a
  dedicated pilot token. Review ambiguous receipts manually.
- Validate live provider and tracker contracts, external agent isolation,
  queue recovery, retention, tenant separation and operational alerts.
  Obtain license review before distribution.

The [roadmap](../ROADMAP.md) records earlier live pilots. They do not
validate the new authority rules or authorize installing them elsewhere.

## Linear visibility evidence

The [Linear pilot](connectors.md#draft-from-an-existing-qa-ticket) read a
synthetic ticket in the approved project and rejected draft intake on a
workspace-visible team. A local replay changing only visibility passed.
The ticket and project were completed and their history retained. Live
private-team intake and deployment credential access remain unverified.

## Synthetic release and external agent evidence

A second private dispatch followed six green checks. A separate job
served the commit on runner loopback and queried it over HTTP. The
[release verifier](governance.md#reconcile-a-release) confirmed the
reservation, first attempt, commit, job and executed probe. This tests
the handoff and evidence path only. Each deployment target still needs
a protected health probe against the actual service.

A local Codex ACP 2.16.1 adapter completed initialization, session creation
and a synthetic review turn with a loopback model fixture. The macOS sandbox
restricted outbound traffic to the fixture port and denied reads of user
files outside the test directory and Node runtime. The test used no
provider secrets. Authenticated inference, Hermes recovery and isolation
on the intended worker remain separate checks.
