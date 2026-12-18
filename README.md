# Hexybot

Hexybot is a planned engineering bot for individual developers and teams. Ask it to review a change, investigate a broken build, implement a ticket, or adapt an upstream improvement to a fork that has gone its own way.

**Project status — design stage.** This repository contains the implementation plan. There is no runnable Action, CLI, GitHub App or published package yet. Commands below illustrate the proposed interface.

## A day with Hexybot

| Where | Request | Expected result |
| --- | --- | --- |
| Terminal | `hexybot review --staged --dry-run` | See what would be sent, to which model, and what was excluded. |
| Pull request | `/hexybot review` | Get evidence, affected lines, missing tests and a coverage summary. |
| Issue | `/hexybot implement` | Turn acceptance criteria into a tested draft PR when policy permits. |
| Fork | `/hexybot upstream scan editor` | Compare upstream changes with the fork’s current behavior and rank transferable improvements. |
| Failed build | An approved CI workflow fails | Diagnose the failure and propose a narrow repair. |
| Dependency update | A Dependabot PR stalls | Distinguish conflicts, broken tests and approval requirements. Fix what can be fixed. |

Each installation chooses its model, credentials, allowed tools, destinations, spending limits and level of automation. A developer can start with a local Pi login. A team can run a pinned Action with its own provider account. A self-hosted GitHub App can later handle cross-system events and resumable decisions.

## Design documents

- [Implementation plan and release gates](docs/implementation-plan.md)
- [Installation, configuration and autonomy](docs/configuration.md)
- [Task playbooks and verification](docs/playbooks.md)
- [Pi, authentication, MCP and token efficiency](docs/runtime.md)
- [Integrations, notifications and questions](docs/integrations.md)

The first milestone is one dependable review from both a laptop and a disposable GitHub repository. A later milestone lets a maintainer authorize Hexybot to open tested draft PRs without asking about every edit. Merging and production changes remain separate decisions.
