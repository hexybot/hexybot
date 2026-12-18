# HexyBot

![HexyBot — a little robot bee following a Git branch](assets/banner.png)

<p align="center">
  <strong>From a bug report to a tested pull request, with your rules at every step.</strong>
</p>

<p align="center">
  <a href="docs/examples.md">See the workflows</a> ·
  <a href="ROADMAP.md">Roadmap</a> ·
  <a href="docs/configuration.md">Settings</a> ·
  <a href="CONTRIBUTING.md">Contribute</a>
</p>

[![Project checks](https://github.com/hexybot/hexybot/actions/workflows/checks.yml/badge.svg?branch=main)](https://github.com/hexybot/hexybot/actions/workflows/checks.yml)

HexyBot is an engineering bot in development for people who maintain software. The goal is to give every repository a teammate that investigates issues, reviews code, fixes broken builds and brings useful changes across diverged forks. You choose the model, the runner and how far it can go on its own.

> [!IMPORTANT]
> **Building the first preview.** You can run the development checks and runner-minute calculator today. The bot commands below illustrate the design. The CLI, Action and GitHub App have not been released.

## Meet HexyBot in an issue

> **Contributor** · Clearing search brings the old results back.
>
> **HexyBot** · I reproduced it by clearing the field while a slow request was still running. The late response overwrites the empty list. I’ll add a regression test and ignore stale responses.
>
> **HexyBot** · The test failed before the fix and passes now. The search suite passed. I opened a draft PR with changes to the handler and its test.

That’s the proposed **automatic** path for a narrow, pre-authorized fix. For a product decision, the conversation changes.

> **Contributor** · Can we export every account field to CSV?
>
> **HexyBot** · That would expose private metadata. I suggest exporting only the columns the current user can see, with the same filters. I’ll test restricted roles and spreadsheet formulas. Proposal **H42** is waiting for an exports owner.
>
> **Code owner** · `@hexybot approve H42`

An owner can also reply `@hexybot reject H42` or narrow the scope. Approval starts the agreed work. Branch protection and review still apply. [See how ownership and decisions work →](docs/issues.md)

```mermaid
flowchart LR
    A["Issue opened"] --> B["Check evidence"]
    B -->|Missing detail| Q["Ask the reporter"]
    B -->|Within standing rules| D["Patch and test"]
    B -->|Owner needed| C{"Decision"}
    C -->|Approve| D
    C -->|Reject| S["Explain and stop"]
    D -->|Checks pass| P["Draft PR"]
    classDef action fill:#a0fac4,color:#060d24,stroke:#060d24
    classDef choice fill:#ffcc19,color:#060d24,stroke:#060d24
    class D,P action
    class C choice
```

## What would you put on autopilot?

| Workflow                                   | What HexyBot would do                                                                                             |
| ------------------------------------------ | ----------------------------------------------------------------------------------------------------------------- |
| [Triage the inbox](docs/issues.md)         | Check for duplicates, try to reproduce bugs and ask only for missing evidence.                                    |
| [Review a PR](docs/playbooks.md)           | Trace callers, check failure cases and flag missing tests with line-level evidence.                               |
| [Keep a fork current](docs/examples.md)    | Find useful upstream changes and adapt their behavior to your architecture.                                       |
| [Unblock Dependabot](docs/playbooks.md)    | Distinguish a broken API from a missing approval. Test a compatibility fix when warranted.                        |
| [Repair CI](docs/playbooks.md)             | Find the first causal failure, reproduce it and propose a patch without weakening the check.                      |
| [Work from a ticket](docs/integrations.md) | Use GitHub alone, or connect Linear, It’s a Plan or Trello. Send a safe update to Slack, Mattermost or a webhook. |

## Your repository, your setup

- **Choose your engine.** Planned routes include Pi with Codex login, Command Code or GLM credentials, plus ACP agents such as Antigravity, OpenCode, Codex and Claude. [Runtime and compatibility](docs/runtime.md)
- **Decide what needs a human.** Turn on suggestions, require owner approval or permit tested drafts for selected tasks. Keep credentials, budgets, rules and data inside each installation. [Configuration guide](docs/configuration.md)
- **Spend minutes on useful work.** Skip duplicate events, stop runners while waiting for answers and test only the relevant scope first. Compare [GitHub-hosted runners, Blacksmith and InstaBox](docs/runners.md), or [run private jobs on your Kubernetes cluster](docs/arc.md) with GitHub Actions Runner Controller.

## Try the development tools

With Node.js 24 and Git installed, run the following from a checkout.

```sh
npm ci --ignore-scripts
npm run check
npm run minutes -- 8 41 6
```

The last command estimates three rounded runner minutes for three short billable jobs. No model key, cloud account or bot installation is needed.

## Help shape the first release

The [roadmap](ROADMAP.md) starts with a local reviewer that shows exactly what it will send before it calls a model. The [implementation plan](docs/implementation-plan.md) breaks that goal into testable changes.

[Describe a workflow](https://github.com/hexybot/hexybot/issues/new?template=feature.yml) · [Report a bug](https://github.com/hexybot/hexybot/issues/new?template=bug.yml) · [Report a security issue privately](SECURITY.md) · [Brand assets](assets/README.md)
