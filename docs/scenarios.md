# Choose what HexyBot owns

Install one role or combine several. Keep one writer per branch, one system
responsible for merge and one deployment workflow. Treat a request to implement,
a review of the resulting PR and permission to ship as separate decisions.

Before copying a workflow, [check its pinned revision](review.md#check-the-workflow-version) and [enroll the repository](review.md#repository-enrollment). Reviewing a human-authored PR also requires a [review grant](authority.md). Start with a [private pilot](readiness.md).

## Starter configurations

| Team                       | Install                                                                                        | Human decision                                                                                |
| -------------------------- | ---------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| Solo developer             | [Review](../examples/review.yml) and [drafts](../examples/hosted-draft.yml)                    | Approve a specific change, inspect the draft                                                  |
| Public project             | [Intake](../examples/issue-intake.yml), review and [follow-up](../examples/follow.yml)         | Owners scope features. A known repair can run unattended                                      |
| Staff QA                   | [Gateway](gateway.md) with trusted reporters, fixed task label, bounded paths and daily limits | Require approval for new capabilities and sensitive areas                                     |
| Existing external reviewer | Follow-up, with `HEXYBOT_REVIEW_MODE=external` in the review workflow                          | Keep the existing reviewer. Explicit `@hexybot review` requests a second opinion              |
| Manager only               | Intake with no draft policy. Set `HEXYBOT_REVIEW_MODE=off` or omit the review workflow         | Humans implement and publish                                                                  |
| Regulated changes          | GitHub Actions drafts with `HEXYBOT_APPROVALS=2`, direct CODEOWNERS and a narrow owner list    | Two distinct eligible owners approve the same digest. Use separate merge and release controls |

## Issue and draft scenarios

| Event                                                      | Decision                                                                                                      |
| ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| Public feature request with clear criteria                 | Clean the title and label it. Wait for owner approval. [Example](https://github.com/hexybot/hexybot/issues/5) |
| A bug report asks for a new option                         | Treat feature wording conservatively. A bug label grants no authority                                         |
| Missing reproduction or outcome                            | Ask one question on opening. The contributor can edit the issue                                               |
| Confirmed regression at a known blob                       | Run the operator's fixed repair and verify both trees. [Example](https://github.com/hexybot/hexybot/pull/8)   |
| New or ambiguous bug                                       | Request owner review. Free text cannot select tools, change the verifier or authorize billing                 |
| Same person votes twice                                    | Count one numeric GitHub user ID                                                                              |
| A vote is removed, permissions change or the issue changes | Recheck before writes. Stop on loss of quorum or revision drift                                               |
| More than 100 ordinary comments during quorum verification | Use a dedicated scoped issue. Verified App progress notes are counted separately                               |
| Stale base or failed baseline                              | Block publication. Investigate CI separately                                                                  |
| Existing task branch after a runner interruption           | Reverify the branch before resuming. The gateway also checkpoints patches                                     |
| Multiple installations                                     | Keep models, budgets, App tokens, owners and tracker scopes separate per installation                         |
| Private vulnerability                                      | Use private reporting. Do not put sensitive evidence in a public issue                                        |

See [public intake](drafts.md#public-issue-intake) for exact controls. With one
approver, comment `@hexybot approve`. With two to five, use a manual preview
and have each owner comment `@hexybot approve DIGEST` with its full digest.
Set `HEXYBOT_APPROVALS` consistently for both workflows. Higher thresholds also
disable unattended repairs and direct manual publication. The default of one
allows a preapproved repair to proceed without another human. Disable that
exception with `HEXYBOT_AUTO_BUGS=false`.

On issue approvals and triage in GitHub Actions, 👀 means work started.
HexyBot removes her temporary reaction and marks the command with 👍 for
success or 😕 for failure. [Automatic jobs](communication.md#reactions)
only use 👀 on the issue. Set `HEXYBOT_REACTIONS=false` for silent operation.
Reactions are best effort. Runner cancellation can leave a stale reaction.

## Follow another reviewer

Install [follow-up](../examples/follow.yml). Set `HEXYBOT_FOLLOW` to JSON.
These sample IDs are placeholders. Use GitHub numeric user IDs for people and
reviewer bots, and GitHub App IDs for check producers.

```json
{
  "repoId": 42,
  "author": 300,
  "tracked": [17, 23],
  "owners": [101, 102],
  "approvals": 1,
  "reviewers": [201],
  "checks": [{ "app": 301, "name": "Project checks" }]
}
```

To include optional bots, add `"advisory": [401, 402]` to the policy with
up to 20 distinct numeric bot user IDs. Pin the follow workflow to a trusted
commit containing this feature. The Actions summary counts review submissions
and inline comments on the current commit, including resolved comments. It
links to nonempty review bodies and ordinary PR comments separately. Check
the revision yourself for conversation reports. Quota, guide and requirements
labels use wording hints and can be wrong. No comment text goes to a model
or into the summary. One extra read covers the first 100 conversation
comments. Pagination or read failure marks coverage incomplete.

Advisory IDs never satisfy required reviews or delay a decision. Keep optional
bots out of `reviewers`, which requires formal approval even if a bot runs out
of quota. Use manual dispatch to refresh after late reports. Remove
`advisory` to disable the extra read.

Match the workflow name in the trigger to your CI workflow. Follow-up runs on
completed PR CI, submitted or dismissed reviews and manual dispatch. With
external review mode, a collaborator's PR `@hexybot handle` requests this
summary instead of another model call. Results appear in the Actions summary.
No PR checkout, model key, review write or merge permission is needed.

| Signal                                                    | Follow-up                                                                      |
| --------------------------------------------------------- | ------------------------------------------------------------------------------ |
| Closed PR or conflict                                     | Stop or resolve the conflict                                                   |
| Failed required check                                     | Investigate CI before review                                                   |
| Missing, ambiguous, stale or wrong-App check              | Wait for current evidence                                                      |
| External reviewer requests changes                        | Route to the author for changes                                                |
| Current inline bot feedback or comment-only review        | Inspect it. Never execute review text or assume it is approval                 |
| Missing formal review on this commit                      | Wait for the configured bot                                                    |
| Author self-approval or insufficient distinct owner votes | Wait for independent owners                                                    |
| Green checks and sufficient reviews                       | Report draft readiness or human handoff. Never submit a formal GitHub approval |

For CodeRabbit, Qodo or a custom reviewer, configure the signals it actually
produces. Use a check for a check-only integration and an empty `reviewers`
array if no formal approval is expected. Issue-thread summaries are not formal
reviews. The follow-up decision clears an inline-only reminder when complete
GitHub thread data for the same head and base proves that all of its comments
are resolved. Partial or unavailable thread data preserves the reminder.
Written review summaries and change requests still count. Pending reviews
leave earlier decisions in place and are excluded from submission counts
and review body links. Optional coverage
counts comments separately, including resolved ones. The follow-up reports
an advisory snapshot and does not authorize a merge. The separate Dependabot
policy does not consume this advisory report. Disable
automatic dependency merges where external approval is mandatory.

## Handoffs that still need integration

- **Linear QA** — [Scoped ticket reads and webhook verification](connectors.md)
  exist. A future dispatcher should deduplicate by tenant, ticket and revision,
  map a trusted staff identity, confirm reproduction, attach evidence and link
  the resulting PR. Require QA sign-off before marking a ticket done.
- **PR remediation** — Select one writer, group repeated findings by revision,
  re-run checks and stop after a bounded number of rounds. Automatic replies,
  branch revisions and resolving review threads remain future work.
- **Approval and release** — A separate approver should verify provenance,
  independence, current checks and protected paths. Formal bot approvals,
  release promotion and redeploy are outside this workflow. Keep deploy off
  until an operator explicitly selects a protected release workflow.

### Waiting for a slow reviewer

The follow-up job takes one snapshot and exits. A waiting result consumes
no runner time between events. GitHub stores the PR, checks and reviews.
A new event recomputes the decision from the current revision. There is no
scheduled polling. Resolving or reopening a review thread alone does not
run this workflow. Use manual dispatch after either action to refresh the
summary, or after a missed event.

The summary lists non-passing required checks, including runs in progress,
skipped runs and missing matches. Resolve a merge conflict first if the
summary also shows one. Only a single result from the configured app on the
current revision can link directly to a check run. Other cases link to
the PR checks view. Upgrade the workflow pin to a revision that includes
this summary to see the details.

Checks, reviews and threads are read separately. They can change during a
run without changing the PR head or base. Before acting on a ready summary,
check the current PR in GitHub and use its native merge protections.

Automatic follow-up requires a repository-specific `repoId` in the follow
configuration. Set `author` to the numeric HexyBot App bot user ID to follow
its same-repository draft branches. Use `tracked` for additional PR numbers
explicitly selected by maintainers. Remove a number to stop tracking it.
Manual dispatch and an explicit external-mode handle request are one-time
inspections. Neither automatically subscribes that PR.

Submitted or dismissed reviews and new inline feedback from configured
owners or reviewer bots wake the job. A completed named CI workflow can
also wake it when GitHub supplies one matching PR. Only a current head
targeting the default branch can pass the automatic live checks. Ordinary
issue conversation comments do not count as reviews. A review event
reports the next step. A separate opt-in [verified follow-up](drafts.md#public-issue-intake)
can act on formal bot change requests for managed drafts. Tracking a human
PR never authorizes that automation.
