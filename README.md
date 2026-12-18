# <img src="assets/github-avatar.png" width="42" alt=""> HexyBot

![HexyBot — a little robot bee following a Git branch](assets/banner.png)

<p align="center">
  <strong>Review a change before you commit it or ask for a second look on GitHub.</strong>
</p>

<p align="center">
  <a href="docs/gateway.md">Install the App</a> ·
  <a href="docs/scenarios.md">Choose a team setup</a> · <a href="docs/examples.md">See the workflows</a> ·
  <a href="ROADMAP.md">Roadmap</a> ·
  <a href="docs/configuration.md">Settings</a> ·
  <a href="CONTRIBUTING.md">Contribute</a>
</p>

[![Project checks](https://github.com/hexybot/hexybot/actions/workflows/checks.yml/badge.svg?branch=main)](https://github.com/hexybot/hexybot/actions/workflows/checks.yml)

HexyBot reviews staged changes and GitHub pull requests. Preview exactly which lines leave your machine, choose your own model and get findings tied to the lines you changed.

**Review preview** · [Local setup](docs/review.md) · [Install on GitHub](docs/review.md#install-in-a-github-repository) · [Workflow file](examples/review.yml)

## Before enabling automation

[Configure PR authority](docs/authority.md) before testing reviews. Other people’s PRs
require an explicit organization review grant.

[Enroll each repository](docs/review.md#repository-enrollment) before installing
or updating any automation workflow. The new templates skip unlisted owner
and repository ID pairs. Existing workflow copies need an update to enforce
this gate. Project checks and the manual runner probe run independently.

## Choose how HexyBot works

Use one model for routine changes. Ask `@hexybot review council` for independent
opinions, or `@hexybot review team` for a lead to assign questions to specialists
and return one review. Named teams can also propose a patch for an approved
issue. [Configure models and routing](docs/orchestration.md#named-teams-and-task-routing)
before using these optional commands.

[Adaptive routing](docs/router.md) lets a planner choose a single reviewer,
council or team for local and GitHub-hosted PR reviews. It is opt-in.
Compare Jev, Flash and Luna locally on synthetic triage tasks.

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

Copy [the pinned workflow](examples/review.yml) into your repository or run `node "$HEXYBOT" init --github` from its root. [Enroll the repository](docs/review.md#repository-enrollment), add the `HEXYBOT_MODEL_KEY` secret, review the workflow and merge it to your default branch. By default it uses Command Code. [Switch providers or customize the model](docs/review.md#install-in-a-github-repository).

On a same-repository PR targeting the default branch, a maintainer with write access can post `/hexybot review`. HexyBot checks the request, sends only selected changes to the model and posts an advisory comment. The publishing job checks every reported line against GitHub's current diff. The Action never checks out the PR.

> [!IMPORTANT]
> The review Action and the optional App have separate permissions. The App is experimental and disabled by default. GitHub publication and Docker verification have been exercised with synthetic fixtures. Run a private pilot before broader deployment.

## From an issue to a draft

**GitHub Actions only.** Install [issue intake](examples/issue-intake.yml) and configure [verified drafts](docs/drafts.md#public-issue-intake). Anyone can file a feature request. HexyBot tidies the title, labels the issue and asks for missing details. An authorized owner can comment `@hexybot approve` to start a draft. A known regression with a matching source fingerprint can use a preapproved repair. Docker runs the configured checks before and after the edit. Inspect [a live draft](https://github.com/hexybot/hexybot/pull/4).

**Optional gateway.** [Set up the GitHub App](docs/gateway.md) on your own server. Start with triage, then allow edits to a few specific files. No Actions runner stays busy while the bot waits for a decision.

> **Contributor** · Clearing search brings the old results back.
>
> **HexyBot** · Does this happen when you clear the field while a request is still running?
>
> **Owner** · `@hexybot answer REF Yes, the slow response repopulates the list.`
>
> **HexyBot** · Ignore stale responses after clearing search. Add a regression case for a response arriving after the field is empty.
>
> **Owner** · `@hexybot approve REF`

Copy the signed reference from the latest reply in place of `REF`. Owners can also reject a proposal. In automatic mode a trusted reporter and a configured label can authorize narrow changes. [Checks must pass on both trees](docs/drafts.md) before HexyBot opens a draft PR. Humans retain merge control.

```mermaid
flowchart LR
    A["Issue opened"] --> B["Check evidence"]
    B -->|Missing detail| Q["Ask for clarification"]
    B -->|Within standing rules| D["Patch and test"]
    B -->|Owner needed| C{"Decision"}
    C -->|Approve| D
    C -->|Reject| S["Stop"]
    D -->|Checks pass| P["Draft PR"]
    classDef action fill:#a0fac4,color:#060d24,stroke:#060d24
    classDef choice fill:#ffcc19,color:#060d24,stroke:#060d24
    class D,P action
    class C choice
```

## Choose a workflow

- **Catch a regression locally.** Run `node "$HEXYBOT" analyze --staged` for [offline checks and SARIF import](docs/quality.md). Try a [pinned ACP agent](docs/acp.md) for an additional review.
- **Keep a diverged fork current.** [Inspect upstream commits](docs/maintenance.md), pin a small upstream change, then ask `@hexybot upstream-port` to adapt it to the files you own.
- **Investigate a failed build.** Use `@hexybot ci` or `@hexybot dependencies` on an issue with reproduction steps. Review the evidence before approving a draft.
- **Bring your existing tools.** [Read a Linear, Trello or It’s a Plan ticket and run scoped MCP diagnostics](docs/connectors.md). [Send task status](docs/gateway.md#operate-and-recover) to Slack, Mattermost or an HTTPS webhook.

[GitHub assistant scenarios, defaults and organization settings](docs/github-assistant.md)

## Your repository, your setup

- **Choose your engine.** The current reviewer supports Codex login, Command Code and OpenAI. Local reviews also support operator-pinned ACP agents. [Runtime and compatibility](docs/runtime.md)
- **Decide what needs a human.** The review Action is advisory. The optional App supports owner approval and tested drafts for selected tasks. Keep credentials, budgets, rules and data inside each installation. [Configuration guide](docs/configuration.md)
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

## License

The [HexyBot Attribution License 1.0](LICENSE) permits commercial use,
modification and redistribution. Retain the license and copyright notice.
Public or commercially used modified versions must also credit HexyBot in
their documentation and somewhere users can readily see it. Using HexyBot
to review a repository does not require adding credit to that repository.
Third-party components retain their own licenses.
