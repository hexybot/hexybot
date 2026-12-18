# Install HexyBot as a GitHub assistant

Install the same pinned Action in each repository. Each organization supplies its own credentials, permissions, billing and runner policies. Use separate App installations and secrets. Repository-level configuration can narrow organization defaults.

| Situation                                           | What HexyBot can do today                                                                                      | Default authority                                                          |
| --------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| Review an open PR                                   | Apply scoped analysis to changed lines. Use a named provider profile for an explicit second pass.              | Advisory comment requested by a maintainer                                 |
| Handle a PR                                         | Run the review workflow and check Node typings against the base branch runtime when applicable.                | Advisory comment. A runtime mismatch recommends closing or revising the PR |
| Handle a feature request or bug                     | Triage an issue, challenge weak evidence or ask a focused question.                                            | Maintainer request with issue triage enabled                               |
| Update a dependency                                 | Create PRs through GitHub Dependabot. The repository policy can squash an eligible, green, exact patch update. | Report only unless explicitly enabled                                      |
| Inspect failed CI, dependencies or upstream changes | Run the read-only CLI reports. A configured gateway can attach their evidence to a draft task.                 | Read-only report by default                                                |
| Plan and implement                                  | A GitHub Actions dispatch or the gateway can verify both trees and open a draft.                               | Scoped paths and tests, with owner approval by default                     |
| Assist a release or deployment                      | Deployment automation remains a roadmap item.                                                                  | Deployment disabled                                                        |
| Review with another agent                           | Use local Codex through Pi or a pinned ACP review agent.                                                       | Advisory review                                                            |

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

These are examples. Models can vary their wording. The shared default and
task-specific guidance live in [personality.ts](../src/personality.ts).
Changing them requires a rebuild. Issue text and PR comments cannot configure
the default. Review criteria, permissions and approval rules stay separate.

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

| Setting                                                                | Default                                 | Use it to                                                                    |
| ---------------------------------------------------------------------- | --------------------------------------- | ---------------------------------------------------------------------------- |
| `HEXYBOT_PROVIDER`, `HEXYBOT_MODEL`                                    | Command Code and its configured default | Pick the installation's standard review model                                |
| `HEXYBOT_MODEL_KEY`                                                    | Unset                                   | Authorize paid API calls through a repository secret                         |
| `HEXYBOT_REVIEW_PROFILES`                                              | Empty                                   | Map review profile names to approved provider, model and secret combinations |
| `HEXYBOT_APP_ID`, `HEXYBOT_INSTALLATION_ID`, `HEXYBOT_APP_PRIVATE_KEY` | Unset                                   | Publish with the installed App. Keep the private key in Actions secrets      |
| `HEXYBOT_ISSUE_TRIAGE`                                                 | Off                                     | Enable maintainer-requested issue triage on GitHub Actions                   |
| `HEXYBOT_DEPENDABOT_AUTOMERGE`                                         | Off                                     | Allow the repository's Dependabot workflow to perform eligible squash merges |

Use a new comment containing exactly `@hexybot handle`. On a PR, HexyBot examines the changed lines and recommends a next step. On an issue with triage enabled, it reads the current title and description and posts a recommendation. Both check the human author's current GitHub permission. The hosted triage workflow makes at most one call per execution and checks its existing comment before calling the model again. Inference can repeat if a run stops before publishing. The [intake workflow](drafts.md#public-issue-intake) also accepts an exact `@hexybot approve` from an authorized owner. It revalidates the comment and issue before publishing.

See [model routing](orchestration.md), [the review installer](review.md), [GitHub-hosted draft setup](drafts.md#run-a-draft-entirely-on-github-actions), and the [gateway settings](gateway.md). Pi handles local Codex authentication today. Hosted workflows support Command Code, OpenAI and the configured subset of Pi API-key providers. The gateway can resume interrupted ACP requests when configured. Each installation must opt in to the providers it can use.

## Dependabot and security updates

Enable GitHub Dependabot alerts and security updates where available. Security PRs can appear independently of the weekly version-update schedule. For repositories without the GitHub security feature, use a separately configured advisory source or keep security review manual until a trusted integration is available.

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
