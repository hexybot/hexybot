# From an approved issue to a human decision

Use GitHub Actions for the first pilot. The issue describes the requested change. The second Actions dispatch records the maintainer’s approval of the preview digest. The draft PR records the verified change. The PR head, configured checks and reviews determine the next action. Keep a link to the Actions summary with the draft so another maintainer can find the decision.

## Install and verify

1. Choose a disposable repository and a synthetic issue with two or fewer editable paths. Start with the [pilot readiness checks](readiness.md) and [draft preflight](drafts.md#check-repository-size-before-enrollment).
2. Set up the [verified draft workflow](drafts.md#run-a-draft-entirely-on-github-actions) and [PR follow-up](scenarios.md#follow-another-reviewer). Check both pins. The follow-up template pinned to `48e3b6a` includes current-thread resolution and optional advisory coverage. Update installed copies explicitly.
3. Dispatch a preview. Record the selected scope, base revision and approved checks. Approve that exact preview and verify that the run opens one draft with the tested revisions and checks.
4. Let the draft's CI run. Ask an independent eligible owner to review the current head. Confirm the follow-up run reports the correct next step. Use manual dispatch after resolving or reopening a thread, or if a delivery was missed. The summary reflects the run's observations and identifies the role or system that can move the current revision forward. Check live review and CI status in GitHub and use its native merge protections for the final decision.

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
