# Install HexyBot as a GitHub assistant

[Documentation](README.md) · [Install the review workflow](review.md#install-in-a-github-repository) · [Check pilot readiness](readiness.md)

Choose the actions maintainers can request in each repository. Start with an advisory review. [Enroll the repository](review.md#repository-enrollment) and [choose which PRs qualify](authority.md). Each organization supplies its own credentials, permissions, billing and runner policies. Use separate App installations and secrets.

| Situation                                           | What HexyBot can do today                                                                                      | Default authority                                          |
| --------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| Review an open PR                                   | Apply scoped analysis to changed lines. Use a named provider profile for an explicit second pass.              | Advisory comment requested by a maintainer                 |
| Handle a PR                                         | Run the review workflow and check Node typings against the base branch runtime when applicable.                | Advisory comment. A mismatch produces a runtime check only |
| Handle a feature request or bug                     | Triage an issue, challenge weak evidence or ask a focused question.                                            | Maintainer request with issue triage enabled               |
| Update a dependency                                 | Create PRs through GitHub Dependabot. The repository policy can squash an eligible, green, exact patch update. | Report only unless explicitly enabled                      |
| Inspect failed CI, dependencies or upstream changes | Run the read-only CLI reports. A configured gateway can attach their evidence to a draft task.                 | Read-only report by default                                |
| Plan and implement                                  | A GitHub Actions dispatch or the gateway can verify both trees and open a draft.                               | Scoped paths and tests, with owner approval by default     |
| Assist a release or deployment                      | [Dispatch a protected release workflow](governance.md#release-handoff) and check the receipt.                  | Deployment disabled                                        |
| Review with another agent                           | Use local Codex through Pi or a pinned ACP review agent.                                                       | Advisory review                                            |

## How HexyBot sounds

HexyBot speaks like a friendly teammate. She gets to the point, explains what
she can tell from the evidence and helps you decide what to do next.

- In reviews, she describes the impact and suggests a small fix. “An empty
  cart makes checkout divide by zero. Check for an empty cart before
  calculating the average.”
- In issue triage, she asks for one detail that would change the decision.
  “Which shipping option did you select when the total changed?”
- In PR conversations, she distinguishes what she knows from what still
  needs checking. “The handler retries once. I can’t see the client timeout
  here, so I’d check that setting next.”

Choose [Friendly, Concise, Professional or Mentor](communication.md) for your repository.
The default is Friendly. A preset guides the prose. Review criteria, permissions
and approval rules stay separate.

## Agent pilot status

The following features have synthetic coverage. Publish the source and
rebuilt Action before installing the pinned templates. Start in a disposable
repository. Existing installations keep their current behavior until upgraded.

| Milestone | Available for a pilot                                                                                                                                                     | Limits                                                                                                                        |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| M5        | [Automatic PR review](review.md#automatic-reviews), incremental selection, suggestions and thread tracking                                                                | Reworded or outdated findings receive hints. Only exact current matches are deduplicated.                                     |
| M6        | [Explore and repair](drafts.md#explore-and-repair-before-publication), edit approved files, run checks and get independent reviews                                        | At most four lookups, 20 approved targets and two revisions. Policy selects checks.                                           |
| M7        | [Branch sync, reviewer requests and feedback](authority.md#maintaining-an-authorized-pr), replacement drafts and [private updates](gateway.md#private-dependency-updates) | Owner authorization required. Private fixes cover exact npm and pip pins and approved source lines.                           |
| M8        | [PR conversations](gateway.md#pull-request-questions), task redirection and [gateway agent recovery](gateway.md#resume-an-interrupted-gateway-agent)                      | Same-repository PRs, three previous exchanges per owner and head. ACP recovery requires compatible agents.                    |
| M9        | [Local concept search, commit history and dependency context](gateway.md#searching-code-and-history)                                                                      | Bounded local vocabulary and similarity index. Pinned references may be public or explicitly shared within one private owner. |
| M10       | [Operator controls](gateway.md#operator-controls-and-estimates), concurrent jobs and [token costs](gateway.md#reported-usage-and-cost)                                    | Loopback dashboard. Estimates depend on provider usage and configured rates. Production isolation needs live validation.      |

## Installation settings

These settings apply to the [review template](../examples/review.yml). Store keys in the [protected environments](review.md#protect-review-credentials). Keep the policy token and provider key separate. For HexyBot's own workflows, see the additional [issue switch](sources.md).

| Setting                                     | Where it goes                          | Effect                                                                               |
| ------------------------------------------- | -------------------------------------- | ------------------------------------------------------------------------------------ |
| `HEXYBOT_REPOSITORIES`                      | Actions variable                       | Enroll owner and repository ID pairs. An absent list skips jobs                      |
| `HEXYBOT_BOT_ID`                            | Actions variable                       | Identify the App bot that owns managed draft PRs                                     |
| `HEXYBOT_ORG_READ_TOKEN`                    | Prepare and publish environment secret | Read the organization policy granting review of other PRs                            |
| `HEXYBOT_PROVIDER`, `HEXYBOT_MODEL`         | Actions variables                      | Choose the default provider and model. Defaults to Command Code                      |
| `HEXYBOT_MODEL_KEY`                         | Reason environment secret              | Authorize calls to the selected provider                                             |
| `HEXYBOT_REVIEW_PROFILES`                   | Actions variable                       | Map [review profiles](orchestration.md) to models and secret names                   |
| `HEXYBOT_APP_ID`, `HEXYBOT_INSTALLATION_ID` | Actions variables                      | Enable optional [App publication](review.md#publish-as-a-github-app)                 |
| `HEXYBOT_APP_PRIVATE_KEY`                   | Publish environment secret             | Sign in as the installed App for publication                                         |
| `HEXYBOT_AUTO_REVIEW`                       | Actions variable                       | Leave unset for manual requests. See [automatic review](review.md#automatic-reviews) |
| `HEXYBOT_ISSUE_TRIAGE`                      | Actions variable                       | Set to `true` for maintainer-requested issue triage                                  |

For issue triage, configure a separate model key in `hexybot-triage`. If using the App, supply its private key there as well and grant Issues write. Keep the gateway's [provider credentials](providers.md) and [draft secrets](drafts.md#run-a-draft-entirely-on-github-actions) separate.

## Request work

For discussion, [enable natural conversations](communication.md#talking-to-hexybot)
and ask “HexyBot, how would you test this?” or quote a finding and ask
“Why?” Only humans can start a conversation. Replies are advisory.

Use a new comment containing the exact command in the PR conversation or issue discussion. The workflow checks the maintainer's current permission. [Approved bots](#allow-other-github-apps) can request triage or a default review.

| Command                                | Where | Result                                                                                                |
| -------------------------------------- | ----- | ----------------------------------------------------------------------------------------------------- |
| `/hexybot review` or `@hexybot review` | PR    | Review the current eligible diff                                                                      |
| `@hexybot handle`                      | PR    | Review the diff and check for a Node typings mismatch when applicable                                 |
| `@hexybot review council`              | PR    | Get [independent reviews](orchestration.md#council-review) after configuring a council                |
| `@hexybot review team`                 | PR    | Ask a [configured lead and specialists](orchestration.md#named-teams-and-task-routing) for one review |
| `@hexybot triage` or `@hexybot handle` | Issue | Read the title and description and recommend a next step when triage is enabled                       |
| `@hexybot approve`                     | Issue | Start an eligible draft with [single-owner intake](drafts.md#public-issue-intake) enabled             |

Issue triage in GitHub Actions checks for an existing comment before making a model call. Inference can repeat if a run stops before publishing. The [self-hosted gateway](gateway.md#ask-about-an-issue) uses signed references for owner decisions.

## Allow other GitHub Apps

Peer commands are off by default. Install the current [review workflow](../examples/review.yml)
on the protected default branch and enroll the repository. Set `HEXYBOT_BOT_ID`
to HexyBot's own numeric bot user ID. For each permission you want to grant,
set the corresponding repository variable to a JSON array of **peer bot user
IDs**, for example `[123456,789012]`. Get the ID from the peer's GitHub
comment author. App IDs and installation IDs identify different things.

| Repository variable   | Exact new comment                      | Where it works                                                 |
| --------------------- | -------------------------------------- | -------------------------------------------------------------- |
| `HEXYBOT_TRIAGE_BOTS` | `@hexybot triage`                      | Open issue with `HEXYBOT_ISSUE_TRIAGE=true`                    |
| `HEXYBOT_REVIEW_BOTS` | `@hexybot review` or `/hexybot review` | Conversation on a [permitted same-repository PR](authority.md) |

Use the [GitHub issue comment event](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#issue_comment)
for both. Have each bot post using its own GitHub App installation token.
Comments created with the workflow's [default token](https://docs.github.com/en/actions/how-tos/write-workflows/choose-when-workflows-run/trigger-a-workflow#triggering-a-workflow-from-a-workflow)
do not start another comment workflow. Use [App publication](review.md#publish-as-a-github-app)
for HexyBot's replies if the peer also listens through Actions.

The Action checks the event sender, actor and live unedited comment. It
rejects self-requests and the shared `github-actions[bot]` identity. Each
grant lets the peer trigger provider usage on eligible issues or PRs.
Repeated requests from the same peer on unchanged issue text or PR revisions
share one published reply. Repeated PR requests can still incur model costs.
Remove the ID to revoke future requests and cancel any in-flight runs.

Peers cannot select a named profile, use `handle`, approve a draft or request
a merge. Inline review comments, free-form replies and the self-hosted
gateway are outside these grants. A publisher can separately
[send signed issues and receive clarification questions](drafts.md#signed-clean-room-spec-bot-bridge)
without permission to run either command.

## Dependabot and security updates

The separate Dependabot workflow uses `HEXYBOT_DEPENDABOT_AUTOMERGE` to opt in to eligible squash merges. Enable GitHub Dependabot alerts and security updates where available. Security PRs can appear independently of the weekly version-update schedule. For repositories without the GitHub security feature, use a separately configured advisory source or keep security review manual until a trusted integration is available.

The [repository policy](../.github/workflows/dependabot-policy.yml) requires successful project checks, a current same-repository Dependabot PR, one exact stable npm patch bump, and a diff limited to the package manifest and every tracked JavaScript lockfile. Other updates, including major security changes and unsupported layouts, go through review. The policy needs GitHub Actions, squash merges, and a workflow token allowed to merge. It uses the regular merge API, so native auto-merge is optional. GitHub branch rules still apply. On installations without strict branch protection, there is a small window for the base branch to advance between the final read and the merge request. The merge request pins the head SHA.

Keep Node typings aligned to the deployed runtime. For this repository, Dependabot's version-update policy excludes major `@types/node` bumps. Move the runtime and typings together after the JavaScript Action, CLI, package managers and workflows pass a migration test.

## Additional scenarios to design and test

- Validate the conflict and failed-check workflows in a private repository. Exercise missing owner responses and recovery after an interrupted update.
- Extend private dependency updates to complex lockfiles and additional ecosystems. Evaluate secret alert handling separately. Keep sensitive details private and leave unsupported alert sources in report-only mode.
- Port a bounded upstream change into a diverged fork, preserving the local architecture and attribution.
- Route tracker tickets and production alerts through a tenant-specific allowlist. Escalate requests that require a product decision or privileged operation.
- Dispatch an existing deployment workflow only when explicitly enabled for the repository. Reuse its environment approvals and record the deployed revision.
- Let independent reviewers evaluate the same evidence with a fixed task and call budget. Show disagreements and retain resumable checkpoints where the harness supports them.

### Follow-up readiness

The follow-up report waits for known mergeability before reporting readiness.
Current-head feedback from configured reviewers requires inspection.
HexyBot can clear resolved inline comments and their empty summary reviews
when GitHub returns complete thread data matching the PR head, base and
comment IDs. Missing data keeps the reminder. Written review summaries
and change requests remain independent. This report never authorizes a write.

## Request a second opinion

On an open, closed or merged PR, post `@hexybot secondopinion` as a new
comment. On a PR or issue you can also add the `hexybot:secondopinion`
label. The spelling `hexybot:secondopinon` is accepted too. The comment
works on issues as well. To request another pass, post a new comment or
remove and reapply the label. A human with current write or admin access
must make the request.

HexyBot posts one advisory comment. A PR pass uses GitHub’s recorded diff
and checks for regressions earlier reviews missed. It covers same-repository
PRs into the default branch under the existing review policy. An issue pass
checks the description and discussion for unresolved requirements and
verification gaps. It cannot verify a linked fix. Neither path reopens,
approves, merges or drafts anything. Removing the label or editing the
command before publication cancels that request.

Install the [second opinion workflow](../.github/workflows/second-opinion.yml)
alongside the review workflow. In another repository set the checkout
anchor’s repository to `hexybot/hexybot` and replace its ref with a reviewed
full commit SHA containing this feature. Use the same enrollment, protected
prepare, reason and publish environments and organization policy as review.
Issues require both `HEXYBOT_GITHUB_ISSUES` and `HEXYBOT_ISSUE_TRIAGE`.
Create the label in GitHub before using it.

The reason job prefers a `secondopinion` profile, then a profile using
`gpt-6.3-astra`, then `deep`, the default and remaining profiles in order.
Only profiles with a supplied key qualify. For Astra with medium effort,
configure an OpenAI review profile with that model and an available API
key such as `HEXYBOT_MODEL_KEY_DEEP`. A provider error stops the run.
This selection does not probe quota or use a personal Codex session.

Each assessment costs a model call and sends up to 12 screened discussion
excerpts of 800 characters each alongside the review snapshot or issue
text. Duplicate detection is best effort. Runs stop on more than 100 files
or entries per discussion endpoint, or a change to the selected evidence
between preparation and publication. For an empty diff or a PR with no
eligible text patches, HexyBot explains the coverage gap without calling
a model.
