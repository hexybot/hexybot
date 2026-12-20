# HexyBot documentation

[Run the offline example](../README.md#try-it-offline) to see a finding on a single staged line. To review your own project, [build the CLI](review.md#build-once) once, then run it from the repository you want to inspect.

## Choose a starting point

[Compare GitHub Actions, the self-hosted gateway and HexyBot Cloud](deployment-options.md). For teams that operate their own installation, see [company deployment](company-hosting.md).

| I want to…                         | Start here                                                        | What happens                                                  |
| ---------------------------------- | ----------------------------------------------------------------- | ------------------------------------------------------------- |
| See what a reviewer would receive  | [Preview a staged patch](review.md#build-once)                    | Prints selected hunks and exclusions locally                  |
| Find common JS and TS mistakes     | [Offline analysis and SARIF](quality.md)                          | Produces a JSON report without a model                        |
| Ask a model about my change        | [Choose a provider](review.md#pick-a-provider)                    | Sends selected changes to the provider and prints findings    |
| Ask for a PR review                | [Set up GitHub Actions](review.md#install-in-a-github-repository) | Posts an advisory comment on an eligible PR                   |
| Turn an issue into a tested draft  | [Verified drafts](drafts.md)                                      | Runs checks on two trees before publishing a draft PR         |
| Keep track of longer conversations | [Self-host the App gateway](gateway.md)                           | Stores tasks and owner decisions in a private SQLite database |

See the [verified draft handoff](handoff.md) for the GitHub-only path from approval to a human decision.

Preview [engineering recipes](recipes.md) for maintenance, CI and chat status.

GitHub automation is in preview. Read [pilot evidence and remaining checks](readiness.md) before using private code. Follow the guides for the revision you run. A copied workflow keeps its own [pinned version](review.md#check-the-workflow-version).

## Review code

- [Practice on repository history](practice.md) compares review, repair and reconstruction on held-out tasks.

- [Design review and browser evidence](design-review.md) runs a private, opt-in comparison with screenshots and an advisory PR summary.
- [Goal-driven checkout QA](goal-qa.md) discovers and replays a synthetic regression on GitHub-hosted runners.
- [Codex login and recovery](codex.md) covers local accounts, unattended use and a synthetic test. [ACP](acp.md) connects a separately installed review agent.
- See [model profiles, councils and teams](orchestration.md) for who sees the patch and how many model calls to expect. [Adaptive routing](router.md) lets a planner choose among approved options.
- [Release evidence](release-evidence.md) links signed provenance, software inventories and passing tests to the artifact and source commit.
- [Compliance review](compliance.md) covers framework skills, code and documentation checks, and private evidence history.
- [Review context](knowledge.md) covers organization and repository MCP tools, Context7, search budgets, skills, diagnostics and visual comparison.
- [Caller maps](quality.md#automatic-caller-selection) add context about affected functions. [Repository learning](quality.md#repository-learning) turns reviewed outcomes into temporary reminders.
- [Troubleshooting](review.md#troubleshooting) covers empty previews, missing credentials, skipped jobs and stale reviews.

## Set up GitHub

- [Choose HexyBot’s voice](communication.md) and [coordinate labels, status and handoffs](communication.md#where-to-post-work-updates) across GitHub, trackers and chat.

[Choose a team setup](scenarios.md) and check [available commands and settings](github-assistant.md). A review workflow can run without the gateway. A GitHub App can also sign review comments [without running a webhook service](review.md#publish-as-a-github-app).

| Task                                        | Guide                                                                           | Starting file                                        |
| ------------------------------------------- | ------------------------------------------------------------------------------- | ---------------------------------------------------- |
| Authorize PR reviews                        | [Enrollment](review.md#repository-enrollment) and [review grants](authority.md) | [Review workflow](../examples/review.yml)            |
| Preview an approved change                  | [Manual dispatch](drafts.md#run-a-draft-entirely-on-github-actions)             | [GitHub Actions draft](../examples/hosted-draft.yml) |
| Handle reports from contributors            | [Public issue intake](drafts.md#public-issue-intake)                            | [Issue intake](../examples/issue-intake.yml)         |
| Accept signed spec-bot issues               | [Signed spec-bot bridge](drafts.md#signed-clean-room-spec-bot-bridge)           | [Issue intake](../examples/issue-intake.yml)         |
| Wait while a contributor works              | [Ownership and follow-up](self-hosting.md)                                      | [Issue watcher](../examples/hexybot-watch.yml)       |
| Track another reviewer's response           | [Follow a PR](scenarios.md#follow-another-reviewer)                             | [PR follow-up](../examples/follow.yml)               |
| Maintain a specific PR                      | [Owner-requested takeover](authority.md#codeowner-takeover)                     | [Takeover](../examples/takeover.yml)                 |
| Approve documentation or dispatch a release | [Governance and receipts](governance.md)                                        | [Governance](../examples/governance.yml)             |

## Operate an installation

- [Team chat](team-chat.md) scopes work in Slack or Mattermost, files Linear issues and records QA results.
- [Gateway setup](gateway.md#connect-a-repository) starts with a [disabled policy](../examples/installation.json). Configure [providers and budgets](providers.md), then [monitor the queue](gateway.md#monitor-the-queue) and [recover failed tasks](gateway.md#operate-and-recover).
- [MCP server](gateway.md#read-repository-status-over-mcp) lets a client read one repository’s status and recent jobs.
- [Cloudflare-native gateway pilot](native-gateway.md) verifies issue delivery and stores a scoped receipt in a Durable Object.
- [Repository recommendations](recommendations.md) compare readiness, track recurring friction and prepare reviewed issue handoffs.
- [Maintenance reports](maintenance.md) inspect CI, dependencies, alerts and upstream changes. [Connectors](connectors.md) read tickets or run scoped MCP diagnostics. [Linear QA](linear-qa.md) covers private submission. [Automatic work sources](sources.md) are experimental.
- [Pipeline bootstrap](pipeline-bootstrap.md) prepares simulator verification and optional release handoff.
- [Simulator QA pilot](simulator-qa.md) covers mobile bug replay, screenshots and optional device farms.
- [Compare runner costs](runners.md) for GitHub-hosted jobs, [one Linux server](vps.md) and [Kubernetes runner scale sets](arc.md). The [optional relay](self-hosting.md#optional-github-app-relay) handles GitHub webhooks separately.

## Contribute and explore the design

Read the [contribution guide](../CONTRIBUTING.md), [license and fork examples](licensing.md), [security policy](../SECURITY.md) and [roadmap](../ROADMAP.md). The [implementation plan](implementation-plan.md) records the original design and acceptance criteria.

The [proposed settings](configuration.md), [automation cookbook](examples.md) and [engineering playbooks](playbooks.md) include commands and formats that the CLI does not accept. The design notes on [issue decisions](issues.md), [integrations](integrations.md) and [runtime compatibility](runtime.md) also cover future work. Use the guides above for installation.
