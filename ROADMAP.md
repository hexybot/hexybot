# HexyBot roadmap

**Current focus** — Prove that one authorized Linear label can take a scoped issue through verification, independent review, repair, merge and confirmed tracker completion without manual intervention. Count each intervention and qualify interrupted runs. [Linear completion pilot](docs/sources.md#finish-a-linear-issue-after-merge) · [GitHub handoff pilot](docs/handoff.md)

## Implementation sequence

The stages below are proposals. The status of existing features and earlier pilots is recorded separately.

1. **Prove the installed workflow.** Check the published pins, approve one synthetic change, verify it and track CI and review on the actual draft. Test interrupted publication, a late review and revoked authorization.
2. **Show work and decisions.** Link source issue, approval, workflow attempt, verified revision and draft. Show the next action on GitHub first. Reuse the gateway queue for operator views. Add a shared persistent record only where GitHub and the queue cannot recover the required state.
3. **Make readiness visible.** Extend the setup checks to identify installed pins and distinguish configured, verified, disabled and unknown capabilities. Show the supported retry path and missing prerequisites.
4. **Measure improvement.** Compare single-model and specialist results, certify one external agent, and evaluate scoped reminders against held-out reviews. Record human interventions, accuracy, latency and cost per verified outcome.
5. **Expand within proven limits.** Extend read-only maintenance reports into an actionable briefing. Pilot reviewed skill proposals, one bounded maintenance responsibility and multi-repository follow-up after isolation, budget and recovery checks pass.

Keep GitHub-only installation viable. Every engineering capability shipped
in HexyBot Cloud must have a supported path in the public project with
operator-supplied infrastructure and credentials. Cloud adds managed
operations. See [deployment options](docs/deployment-options.md) for the
boundary and release checks. Use the [company deployment guide](docs/company-hosting.md)
to pilot the workflow under an organization’s own accounts.

See the [pilot gates and remaining work](docs/readiness.md) before installation.

## What you can run

- **M0 and M1** · [Staged review, Codex login, Command Code, OpenAI and the pinned Action](docs/review.md). One live Command Code smoke test correctly identified a seeded min/max inversion at line 1 in about five seconds. The public repository pilot ran all three review jobs and produced one App-authored comment on the correct line of a synthetic PR. Codex refresh, OpenAI and the private PR pilot remain opt-in.
- **M2** · [Issue triage and owner decisions](docs/gateway.md), [offline diagnostics, imports and path maps](docs/quality.md), [maintenance reports](docs/maintenance.md), [engineering recipes](docs/recipes.md) and independent status delivery. The deterministic evaluator found all ten seeded cases and flagged none of five clean controls. These are fixture results. [Inline GitHub reviews](docs/review.md#inline-github-reviews) are optional. [Portable Gortex caller maps](docs/quality.md#gortex-caller-maps) work with externally refreshed indexes. [Automatic caller selection](docs/quality.md#automatic-caller-selection) is opt-in for local and reviews in GitHub Actions.
- **M3** · [Verified drafts](docs/drafts.md) for bounded full trees with passing baseline checks by default. GitHub Actions supports an approved issue-to-draft run. Offline tests cover authorization, stale approvals, publication and replay. The sandbox workflow runs the real offline verifier with synthetic GitHub responses. [Draft #4](https://github.com/hexybot/hexybot/pull/4) passed live verification and CI. [Draft #9](https://github.com/hexybot/hexybot/pull/9) added a test on top of [draft #6](https://github.com/hexybot/hexybot/pull/6). Its first CI run needed a manual formatting correction. An opt-in repair requires a trusted verifier to signal the expected regression with exit code 42.
- **M4** · [ACP](docs/acp.md), [manual tracker and MCP connections](docs/connectors.md), [GitHub App, SQLite queue and administration](docs/gateway.md). [Owner-dispatched drafts](docs/connectors.md#draft-from-an-existing-qa-ticket) support existing Linear, Trello and It's a Plan tickets with synthetic coverage. [Automatic intake and workflow verification](docs/sources.md) are experimental. Live draft and device workflow pilots, external agent certification and production multi-tenant operations remain open.

[Scoped review context](docs/knowledge.md) has synthetic coverage for organization and repository MCP grants, Context7, DeepWiki, multi-provider search and skills. Live provider compatibility and cache policy checks remain pilot work.

[Compliance review](docs/compliance.md) supports opt-in framework guidance and private code and documentation evidence. [Release checks](docs/release-evidence.md) trace requirements to signed test results, provenance and inventory for one artifact. Offline synthetic fixtures cover both supported SBOM formats. A full repository audit and a private latest-status workflow cover the default branch and open same-repository pull requests. Live hosted and enterprise rollout checks remain open.

## Communication milestone

[HexyBot’s voice and communication](docs/communication.md) now have synthetic coverage for four presets, scope-specific approvals, advisory coverage, draft summaries and handoffs. The next pilot should verify a managed draft conversation, review limits and tracker status delivery on the published revision. Existing workflow pins still need an explicit upgrade.

## Harness improvement plan

The [checkout QA pilot](docs/goal-qa.md) compares bounded browser exploration
with goal-driven discovery and independent replay on GitHub-hosted Ubuntu.
The [browser repair probe](docs/goal-qa.md#reproduce-a-reported-browser-bug)
connects approved static page regressions to issue intake and verified drafts.
A real issue and live publication remain pilot work.

The verified draft pilot remains the priority. These phases propose how to
measure and improve the work around each model call. Use synthetic tasks
and fake providers first. Keep authorization, verification and publication
under independent control.

1. **Observe and prevent wasted work (in progress).** [Draft revisions](docs/drafts.md#context-and-revisions)
   stop on a repeated rejected tree within a run. [Draft outcomes](docs/drafts.md#inspect-draft-outcomes)
   report failure categories, elapsed time and input size by phase on the
   gateway, GitHub Action and source worker. Next, detect stalled agents
   and add per-phase estimated cost where providers report usage.
   Extend [gateway routing metrics](docs/router.md) to track first-attempt
   success, successful repairs and cost per verified draft across runtimes.
2. **Learn from outcomes (in progress).** [Local history replay and paired strategy comparisons](docs/quality.md#repository-intelligence) have synthetic coverage. The gateway suggests follow-ups for confirmed misses and recurring failures. [Repository practice](docs/practice.md) now exercises reverse fixes, clean controls,
   feature reconstruction, repair, reminder pruning and advisory certification
   with synthetic Git history. Proposed next steps include live trials with
   independently graded tasks and comparisons of tool sets. Keep approved repository
   lessons scoped to their installation. Exclude private prompts and raw logs.
3. **Adapt execution (proposed).** Evaluate when to retrieve more context,
   consult a specialist or escalate to another approved model. Compare
   reviewer roles by unique confirmed defects and false positives. Exercise
   recovery across crashes and permission changes without duplicate writes.
4. **Optimize continuously (proposed).** Generate alternative configurations
   and replay them offline against the same tasks and model versions. Compare
   edit formats, including line anchors, and consider model adapters only
   after establishing a baseline. Require human review before changing
   defaults. Reject variants that weaken isolation or publication checks.

### Pi package follow-ups

These are proposals for the existing HexyBot runtime.

1. Extend draft recovery visibility in the GitHub run summary. Add stall
   detection and use reported provider usage to estimate cost by phase.
   Measure first-pass verification, repairs and human interventions.
2. Extend signed GitHub clarifications with structured maintainer choices.
   Bind choices to the task and revision. Evaluate independent checks against
   issue acceptance criteria and the verified candidate.
3. Benchmark early diagnostics, bounded context compression and symbol
   navigation on the same tasks. Compare verified outcomes, latency and cost
   with the existing checks and context selection.
4. Propose repository lessons and synthetic regressions from confirmed
   failures. Require maintainer review and evaluate changes on held-out tasks.
5. Compare the existing review teams and escalation ladder with an advisor
   called only when a run needs help. Account for provider capacity and
   quotas when selecting from approved routes.

## Future orchestration

[Model profiles and task recovery](docs/orchestration.md) are available. [Council reviews](docs/orchestration.md#council-review) support two or three named profiles. [Named teams](docs/orchestration.md#named-teams-and-task-routing) support a lead and one or two specialists for reviews and approved drafts. [Named local ACP sessions](docs/acp.md#resume-an-interrupted-review) support retry and restart. [Gateway ACP recovery](docs/gateway.md#resume-an-interrupted-gateway-agent) supports interrupted prompts on compatible agents.

Draft workflows in GitHub Actions apply and verify a bounded patch from an explicitly approved issue. Public issue intake can start a scoped draft on owner approval or match a preapproved repair. General task selection and cross-run checkpoints remain roadmap items. Installation policy controls which tasks can proceed automatically. [Documentation approvals and release dispatch](docs/governance.md) are opt-in. Writes are disabled by default. [Private QA submission to Linear](docs/linear-qa.md) has offline coverage.

### Experimental multi-repository work

[Verified campaigns](docs/campaigns.md) stage grouped edits across enrolled
repositories and run combined checks before releasing drafts. Browser
exploration, screenshot comparison, OCR, scanner reproduction and offline
lockfile resolution have local fixtures. Live campaign publication remains
unverified. The opt-in [design review pilot](docs/design-review.md) adds
revision-bound browser evidence to private GitHub pull requests.

The App can [track linked issues and stacked PRs](docs/gateway.md#track-linked-issues-and-stacked-prs),
gate a root draft, create an operator-approved prerequisite, select
[private diagnostic context](docs/gateway.md#select-private-mcp-context)
and [route task feedback](docs/gateway.md#route-and-track-feedback).
[Multiple plans and signed cross-repository dispatch](docs/gateway.md#multiple-plans-and-automatic-dispatch),
public prerequisite backlinks and [native Figma renewal](docs/gateway.md#native-figma-authorization)
have synthetic coverage. The gateway supports stored plans, owner-selected
templates, webhook refreshes, shared dependency reads and automatic archival.
Tracking, write and estimated model budgets have local tests. Live integration
pilots and load testing at the upper settings remain open.

## Next verification gates

1. Run the opt-in provider checks and a private Action pilot. Confirm one comment per authorized request and no publication after a revision or permission change.
2. Exercise real Docker isolation and GitHub App draft publication on a disposable host. Test a crash at each external write, a 24-hour pause and two installations with opposing policies.
3. Validate one real ACP agent, one tracker and one scoped diagnostic tool at a time. Measure provider cost and missed findings on a larger benchmark before broadening defaults.

## How work moves

Use a [task or proposal](https://github.com/hexybot/hexybot/issues/new/choose) to agree on one outcome and what would prove it. Link the implementation PR. Include before-and-after evidence, verification, costs and rollback. Mark a feature available only when a clean install demonstrates it. [Contribution guide](CONTRIBUTING.md) · [Detailed backlog](docs/implementation-plan.md)

The [M5–M10 pilot](docs/github-assistant.md#agent-pilot-status) includes a local dashboard with optional administration, usage and cost estimates. HexyBot Cloud remains a preview. [Owner-requested takeover](docs/authority.md) includes an experimental protected merge path. It is off by default. A deployment must remain useful with just GitHub and its own model account.
