# From an approved issue to a human decision

Use GitHub Actions for the first pilot. The issue describes the requested change. The second Actions dispatch records the maintainer’s approval of the preview digest. The draft PR records the verified change. The PR head, configured checks and reviews determine the next action. Keep a link to the Actions summary with the draft so another maintainer can find the decision.

## Install and verify

1. Choose a disposable repository and a synthetic issue with two or fewer editable paths. Start with the [pilot readiness checks](readiness.md) and [draft preflight](drafts.md#check-repository-size-before-enrollment).
2. Set up the [verified draft workflow](drafts.md#run-a-draft-entirely-on-github-actions) and [PR follow-up](scenarios.md#follow-another-reviewer). Check both pins. The follow-up template pinned to `ed3c3b0` names blocking checks and identifies stopped runs that need a decision. Update installed copies explicitly.
3. Dispatch a preview. Record the selected scope, base revision and approved checks. Approve that exact preview and verify that the run opens one draft with the tested revisions and checks.
4. Let the draft's CI run. Ask an independent eligible owner to review the current head. Confirm the follow-up run reports the correct next step. Use manual dispatch after resolving or reopening a thread, or if a delivery was missed. The summary reflects the run's observations and identifies the role or system that can move the current revision forward. Check live review and CI status in GitHub and use its native merge protections for the final decision.

When a required check finishes without passing, inspect its linked result. A cancelled, stale, skipped or neutral run puts the next decision with the PR author. It keeps the automation waiting and cannot trigger a repair on its own. An installed workflow needs a revision containing this change.

## Exercise failure and recovery

- With the issue, policy and base unchanged, dispatch the draft workflow again with the same approval digest. Confirm that the run returns the original draft and creates no second PR.
- Replay a duplicate follow-up delivery and an older review after a head change. Confirm that the duplicate recomputes the advisory decision and the older event cannot report readiness for the new head.
- Observe a draft with failing CI, an unresolved review and a resolved inline-only review. Confirm that complete evidence can clear the last reminder and that partial evidence preserves it. Keep optional advisory reviewers outside the required approval list.
- Interrupt an approved run during publication in the disposable repository. Compare the branch, verified tree and draft against the receipt. Follow the [same-run recovery procedure](orchestration.md#resume-a-draft-in-github-actions) when its prerequisites apply. If publication cannot be established safely, inspect GitHub before authorizing further writes.
- Change the issue or revoke the grant before publication. Confirm that the worker stops. A revised request needs a fresh preview and approval.

Record the workflow pins, run IDs, draft and tested revisions, checks, remaining decisions, and any unplanned human intervention. A local replay and a live pilot answer different questions. Record which one supplied each result.

## Turn a confirmed failure into a regression

1. Record the installed pin, run, verified tree and observed failure. Review
   check results on the exact draft head.
2. Reduce the failure to a synthetic fixture with a nearby case that should
   pass. Keep repository content, raw transcripts and credentials out of
   the fixture.
3. For a recurring repository-specific failure, propose a short instruction
   through the [review skill workflow](knowledge.md#import-a-review-skill).
   Have a maintainer check the instruction against the evidence and approve
   its scope before deployment.
4. Compare the change on tasks outside the originating fixture. Use
   verifier outcomes, first-pass success, model usage and human interventions
   to decide whether it improves the workflow.

## Find a draft in the gateway

Open **Recent work** in the repository operator dashboard and expand the job.
The details link the issue, owner approval when supplied as a comment, draft
PR and live GitHub checks. The verified tree and published head describe the
recorded publication. Open the PR to inspect its current head and reviews.
For interrupted publication, inspect the branch and existing PR before retrying.

### Find a gateway draft attempt in the logs

Open the draft's **Job details** in the operator dashboard and copy its
`operationId`. Search the gateway or its configured log destination for that
ID. The corresponding `draft.attempt.finished` event records the attempt,
result, phase time, model calls and candidates checked. It includes an
estimate for priced responses when rates are available. Unpriced responses
are excluded from that estimate. Check the queue and GitHub before retrying
an interrupted publication.

## Repeat the synthetic Actions pilot before release

From a trusted full clone with Node 24, run `node scripts/check-pins.ts`.
It checks the installed and example follow-up and preview steps against
reviewed pins. It checks out each distinct revision in a clean temporary
repository, installs the preview's frozen dependencies from npm and requires
a change request and an approval digest using synthetic GitHub responses.
It never runs commands taken from workflow YAML. Update the pin list in
[the check](../scripts/pin-plan.ts) after reviewing a new revision.

Run `npm run test:actions` offline. These tests also run in the normal PR
checks. They cover approval changes, denied writes, lost publication responses,
duplicate deliveries, repairs and reviewer decisions. After workflow changes,
use Docker, actionlint and act with `npm run test:actions:local`. It copies only
the fixture into a temporary repository and requires the synthetic PR job to
fail on the candidate and pass on the repair.

For the live check, use a new private repository named
`hexybot-actions-sandbox` with issues and Actions enabled. Push only the
contents of [the fixture](../scripts/actions-fixture/source.txt), including
[its workflow](../scripts/actions-fixture/.github/workflows/fixture.yml),
to an empty main branch using SHA-1 Git and LF endings. Keep other writers,
secrets and automatic PR description editors out of the sandbox. Editing
the draft body can prevent HexyBot from recognizing it on replay.

From a trusted checkout with Node 24 and Linux Docker at
`/var/run/docker.sock`, supply a sandbox-only `GH_TOKEN` with contents, issues
and pull requests write access and checks read access. Use a token that can
trigger PR workflows. Substitute the owner and numeric repository ID below.

```sh
docker pull node@sha256:deb5d6677935319519001805859a80efb24b45a7e9e291f574809f3b938eba6f
node scripts/sandbox-preflight.ts
npm run test:actions:live -- OWNER/hexybot-actions-sandbox 12345 --create-and-close
```

The preflight checks Docker socket access, the pinned image and a read-only
fixture mount under the verifier's offline restrictions. It never pulls an
image or changes Docker settings.

The live command authorizes one synthetic issue and its fixed repair. It checks
repository identity and the fixture tree, runs the draft engine with canned
edits and real Docker verification, drops the branch creation response and
retries. It expects one draft, a failing GitHub Actions job, an in-place
repair and a passing job on the new head. The review request is simulated
against that head. This exercises the engine from the operator machine.
Use the installed pilot above for live owner approval and reviewer identities.

Record the final JSON from each run. Average the passed and recovered flags
over completed runs, and track extra publication writes during recovery,
elapsed milliseconds and estimated rounded fixture job minutes. These
exclude other apps and runner queue time from the minute estimate. The
command closes the draft and issue and removes the temporary branch.
After a hard interruption inspect the printed issue and branch before
cleaning up. Never merge the synthetic draft.

## Recover missed PR events and measure usage

Prefer the [persistent inbox](native-gateway.md#recheck-waiting-prs-without-holding-a-runner)
for managed drafts. For Actions-only installations, keep event-driven
follow-up and dispatch it manually for a missed event. For automatic
recovery copy [the optional workflow](../examples/follow-recovery.yml)
into the default branch's workflows directory and set
`HEXYBOT_FOLLOW_RECOVERY=true` alongside the existing follow-up settings.
One read-only job inspects up to 20 eligible PRs among at most 100 open
PRs twice an hour. Larger installations should use the inbox. This costs
up to 48 scheduled job starts a day even when idle. Leave it disabled
when the inbox is available. No job sleeps awaiting a review.

Automatic reviews in `all` mode cancel superseded runs for the same PR.
Manual requests remain separate. Reuse successful current-revision
checks and inspect failed jobs before rerunning. Keep automatic repairs
within the configured round cap. With the ed3c3b0 pin, automatic
updates stop when every requesting bot already made the same
request on an earlier head. Inspect the remaining concerns manually.
Update existing remediation workflows explicitly. Check the update and round
settings before upgrading. When enabled, automatic updates use a repository-scoped
App token to write to the managed draft branch.

With a repository-scoped `GH_TOKEN` that can read Actions and PRs, run
`node scripts/pr-usage.ts owner/repo 42` after jobs settle. The report
separates elapsed PR seconds from summed runner seconds, rounded job
minutes, reruns and HexyBot review attempts. It covers head-branch runs
explicitly associated by GitHub, including parallel jobs. Unlinked runs,
default-branch follow-ups and deleted history can be missing. This is
an estimate before allowances. Elapsed time includes human waits and
overlapping jobs, so subtracting runner seconds cannot measure idle time.
