# HexyBot

![HexyBot — a little robot bee following a Git branch](assets/banner.png)

<p align="center">
  <strong>Review a change before you commit it or ask for a second look on GitHub.</strong>
</p>

<p align="center">
  <a href="docs/examples.md">See the workflows</a> ·
  <a href="ROADMAP.md">Roadmap</a> ·
  <a href="docs/configuration.md">Settings</a> ·
  <a href="CONTRIBUTING.md">Contribute</a>
</p>

[![Project checks](https://github.com/hexybot/hexybot/actions/workflows/checks.yml/badge.svg?branch=main)](https://github.com/hexybot/hexybot/actions/workflows/checks.yml)

HexyBot reviews staged changes and GitHub pull requests. Preview exactly which lines leave your machine, choose your own model and get findings tied to the lines you changed.

**Review preview** · [Local setup](docs/review.md) · [Install on GitHub](docs/review.md#install-in-a-github-repository) · [Workflow file](examples/review.yml)

## Try a local review

With Node 24, Git and Bun, build once. [pnpm and npm work too](docs/review.md#build-once).

```sh
git clone https://github.com/hexybot/hexybot.git
cd hexybot
bun install --frozen-lockfile --ignore-scripts
bun run build
export HEXYBOT="$PWD/dist/cli.js"
```

From any trusted Git repository with a staged change, preview it offline. The last two commands sign in with Codex via Pi and send the selected patch for review.

```sh
node "$HEXYBOT" review --staged --dry-run
node "$HEXYBOT" login codex
node "$HEXYBOT" review --staged --provider codex
```

Prefer an API key? [Command Code and OpenAI](docs/review.md#command-code-or-openai-api) work locally and in the Action.

## Request a GitHub review

Copy [the pinned workflow](examples/review.yml) into your repository or run `node "$HEXYBOT" init --github` from its root. Add the `HEXYBOT_MODEL_KEY` secret, review the workflow and merge it to your default branch. By default it uses Command Code. [Switch providers or customize the model](docs/review.md#install-in-a-github-repository).

On a same-repository PR targeting the default branch, a maintainer with write access can post `/hexybot review`. HexyBot checks the request, sends only selected changes to the model and posts an advisory comment. The publishing job checks every reported line against GitHub's current diff. The Action never checks out the PR.

> [!IMPORTANT]
> This preview is tested with synthetic GitHub and model responses. Verify it on a small private PR before wider use. The issue, repair, automation and integration examples below describe planned features.

## Planned issue workflow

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

- **Choose your engine.** The current reviewer supports Codex login, Command Code and OpenAI. GLM and ACP agents are planned. [Runtime and compatibility](docs/runtime.md)
- **Decide what needs a human.** The preview is advisory. Future policies will allow owner approval and tested drafts for selected tasks. Keep credentials, budgets, rules and data inside each installation. [Configuration guide](docs/configuration.md)
- **Spend minutes on useful work.** Skip duplicate events, stop runners while waiting for answers and test only the relevant scope first. Start with GitHub-hosted runners, [connect a VPS or spare server](docs/vps.md) for trusted jobs, or [compare managed runners](docs/runners.md).

## Try the development tools

With Node.js 24 and Git installed, run the following from a checkout.

```sh
npm ci --ignore-scripts
npm run check
npm run minutes -- 8 41 6
```

The last command estimates three rounded runner minutes for three short billable jobs. No model key, cloud account or bot installation is needed.

## Help shape the first release

The [roadmap](ROADMAP.md) tracks the review preview, live verification and future automation. The [implementation plan](docs/implementation-plan.md) breaks that goal into testable changes.

[Describe a workflow](https://github.com/hexybot/hexybot/issues/new?template=feature.yml) · [Report a bug](https://github.com/hexybot/hexybot/issues/new?template=bug.yml) · [Report a security issue privately](SECURITY.md) · [Brand assets](assets/README.md)
