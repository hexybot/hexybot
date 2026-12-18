# HexyBot roadmap

**Current focus** — Validate the review Action and [optional GitHub App](docs/gateway.md) in disposable installations. The CLI and App have offline implementation coverage. Live compatibility and production hardening are separate gates.

## What you can run

- **M0 and M1** · [Staged review, Codex login, Command Code, OpenAI and the pinned Action](docs/review.md). One live Command Code smoke test correctly identified a seeded min/max inversion at line 1 in about five seconds. The public repository pilot ran all three review jobs and produced one App-authored comment on the correct line of a synthetic PR. Codex refresh, OpenAI and the private PR pilot remain opt-in.
- **M2** · [Issue triage and owner decisions](docs/gateway.md), [offline diagnostics, imports and path maps](docs/quality.md), [maintenance reports](docs/maintenance.md) and independent status delivery. The deterministic evaluator found all ten seeded cases and flagged none of five clean controls. These are fixture results. Inline GitHub annotations and symbol-level graph integration remain open.
- **M3** · [Verified drafts](docs/drafts.md) for small repositories with passing baseline checks. Offline tests cover the publisher, replay and Docker command construction. Live container isolation, real permissions and failure recovery still need a pilot. Repair of an already failing baseline is outside the current verifier.
- **M4** · [ACP](docs/acp.md), [manual tracker and MCP connections](docs/connectors.md), [GitHub App, SQLite queue and administration](docs/gateway.md). External agent certification, live tracker contracts, automatic tracker dispatch and production multi-tenant operations remain open.

## Future orchestration

[Model profiles and task recovery](docs/orchestration.md) are available. Independent council reviewers and durable sessions for compatible subagents are future work.

GitHub-hosted implementation should plan, apply and verify a bounded patch before opening a draft. Installation policy controls which tasks can proceed automatically. Deployment is disabled by default. Opt-in deployment should dispatch an explicitly configured repository workflow after its required checks and approvals, using that workflow’s existing environment protections.

## Next verification gates

1. Run the opt-in provider checks and a private Action pilot. Confirm one comment per authorized request and no publication after a revision or permission change.
2. Exercise real Docker isolation and GitHub App draft publication on a disposable host. Test a crash at each external write, a 24-hour pause and two installations with opposing policies.
3. Validate one real ACP agent, one tracker and one scoped diagnostic tool at a time. Measure provider cost and missed findings on a larger benchmark before broadening defaults.

## How work moves

Use a [task or proposal](https://github.com/hexybot/hexybot/issues/new/choose) to agree on one outcome and what would prove it. Link the implementation PR. Include before-and-after evidence, verification, costs and rollback. Mark a feature available only when a clean install demonstrates it. [Contribution guide](CONTRIBUTING.md) · [Detailed backlog](docs/implementation-plan.md)

A dashboard, hosted service and automatic merging are outside the first release. A deployment must remain useful with just GitHub and its own model account.
