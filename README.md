# ![HexyBot](assets/banner.png)

<p align="center">
  <strong>A self-hosted engineering teammate for GitHub, powered by your choice of model.</strong>
</p>

<p align="center">
  <a href="#try-it-offline">Try it offline</a> ·
  <a href="docs/README.md">Documentation</a> ·
  <a href="docs/review.md#install-in-a-github-repository">GitHub setup</a> ·
  <a href="ROADMAP.md">Roadmap</a> ·
  <a href="CONTRIBUTING.md">Contribute</a>
</p>

[![Project checks on main](https://github.com/hexybot/hexybot/actions/workflows/checks.yml/badge.svg?branch=main)](https://github.com/hexybot/hexybot/actions/workflows/checks.yml)

Start with local or GitHub review. When you need help implementing a change, an authorized maintainer can approve a bounded issue and receive a draft PR with verification results. HexyBot can track the PR's checks and reviews and report the next decision. GitHub Actions can run this workflow without an always-on HexyBot server.

Use the CLI or GitHub Actions with your own credentials. Add the self-hosted
gateway for persistent queues, conversations and administration. HexyBot
Cloud is our optional managed service. The public project provides the
engineering capabilities across both deployments.

[Compare deployment options](docs/deployment-options.md)

[Verified draft handoff](docs/handoff.md) · [Pilot readiness](docs/readiness.md) · [Project website](https://hexybot.github.io/)

Inspect the patch before you share it. HexyBot can spot common JavaScript and TypeScript mistakes offline or send selected changes to a model for a broader review. Each finding points to an added line and suggests a fix.

JavaScript's default sort puts `10` before `2`. Here's the finding you can reproduce below.

![Illustrated finding on scores.js line 1. The numeric-sort rule suggests passing a numeric comparator such as (a, b) => a - b.](assets/review-example.svg)

## Guided setup

After the [frozen install](docs/review.md#build-once), run `npm run setup` from the checkout on macOS or Linux. To prefill IDs using an authenticated GitHub CLI, run `npm run setup -- OWNER/REPO`. Open the printed loopback URL as `operator` using the password in the temporary file.

Run `npm run setup -- --org ORG` to [find incomplete installations](docs/gateway.md#find-incomplete-installations) across repositories you administer.

Preview [engineering recipes](docs/recipes.md) for CI, dependencies and repository maintenance, or choose a local review, GitHub Actions instructions, or a [gateway starter policy](docs/gateway.md#guided-setup). The local server exits after 30 minutes or Ctrl+C. Generating instructions makes no changes on GitHub.

## Try it offline

Build from source with Git, Node.js 24 and npm. [Bun and pnpm](docs/review.md#build-once) work too. Once built, the example needs no network, account or API key.

```sh
git clone https://github.com/hexybot/hexybot.git
cd hexybot
npm ci --ignore-scripts
npm run build
export HEXYBOT="$PWD/dist/cli.js"
```

Run this in the same shell on macOS or Linux. It stages a single line in a temporary Git repository and returns to your original directory when it finishes.

```sh
(
  set -e
  demo=$(mktemp -d)
  trap 'rm -rf "$demo"' EXIT
  cd "$demo"
  git init -q
  printf '%s\n' 'const scores = [2, 10].sort()' > scores.js
  git add scores.js
  node "$HEXYBOT" review --staged --dry-run
  node "$HEXYBOT" analyze --staged
)
```

The preview shows the patch. The JSON report includes `numeric-sort` at `scores.js:1`. Try changing `.sort()` to `.sort((a, b) => a - b)` in the example and run it again. Expect `"findings": []`. The [offline rules](docs/quality.md) cover a small set of JavaScript and TypeScript mistakes.

## Review your own change

In a trusted repository, stage your edits with Git and preview the selection. Unstaged edits stay out of the review.

```sh
node "$HEXYBOT" review --staged --dry-run
```

Read the surrounding lines, deletions and skipped files too. Secret filters can miss sensitive text. If the patch is safe to share, choose **one** live route. These calls can use your subscription or API budget.

| Provider                                                  | Set up once                   | Request a review                                          |
| --------------------------------------------------------- | ----------------------------- | --------------------------------------------------------- |
| [Codex](docs/codex.md)                                    | `node "$HEXYBOT" login codex` | `node "$HEXYBOT" review --staged --provider codex`        |
| [Command Code](docs/review.md#command-code-or-openai-api) | Set `CMD_API_KEY`             | `node "$HEXYBOT" review --staged --provider command-code` |
| [OpenAI](docs/review.md#command-code-or-openai-api)       | Set `OPENAI_API_KEY`          | `node "$HEXYBOT" review --staged --provider openai`       |

[More Pi models](docs/orchestration.md#additional-pi-models) · [External ACP agents](docs/acp.md) · [Troubleshooting](docs/review.md#troubleshooting)

## Request a GitHub review

After [setup](docs/review.md#install-in-a-github-repository), a maintainer with write access can post `/hexybot review` on an eligible PR. The Action reads the diff through GitHub's API without checking out the PR. It validates the findings against the current revision before posting one advisory comment.

You can [allow other GitHub Apps](docs/github-assistant.md#allow-other-github-apps) to request issue triage or PR review. Each permission is separate and off by default.

![Three separate jobs prepare the diff, ask the model for findings, then recheck permissions and publish. Only the middle job receives the model key.](assets/review-flow.svg)

> [!IMPORTANT]
> The GitHub workflows are in preview. Confirm the [pinned revision](docs/review.md#check-the-workflow-version) is published before installation. [Enroll the repository](docs/review.md#repository-enrollment) and [grant review access](docs/authority.md) for human-authored PRs. Start with a [disposable pilot](docs/readiness.md).

One model handles a standard review. With a [council](docs/orchestration.md#council-review) configured, request independent opinions with `@hexybot review council`. With a [team](docs/orchestration.md#named-teams-and-task-routing), use `@hexybot review team` for one review that combines specialist feedback.

## Go from an issue to a draft

The [verified draft workflow](docs/drafts.md) has its own permissions. An owner reviews the goal, editable paths and check command. By default, the same checks must pass on the original code and the proposed change in isolated Docker runs. HexyBot then opens a draft for human review. [See a pilot draft](https://github.com/hexybot/hexybot/pull/4).

- **GitHub Actions** supports [manual dispatch](docs/drafts.md#run-a-draft-entirely-on-github-actions), [issue intake](docs/drafts.md#public-issue-intake) and [signed spec-bot intake](docs/drafts.md#signed-clean-room-spec-bot-bridge) for pairing with an Ed25519-signed specification bot across SHA-1/SHA-256 repositories and Rust, TSX, Go, Python, JS and TS projects. No always-on server is required.
- **The experimental gateway** runs on your own host. It keeps [issue conversations and owner decisions](docs/drafts.md#clarify-a-bug-report) in a local queue and can [resume interrupted work](docs/orchestration.md#resume-a-draft-or-start-over).

See [team setups](docs/scenarios.md) for examples and the [documentation index](docs/README.md) for integrations, maintenance and operations.

## Contribute

A [test case for a missed bug or a false alarm](CONTRIBUTING.md#reproduce-an-offline-finding) makes a useful first contribution. Use synthetic data. From the HexyBot checkout, run `npm run check` to test the source, documentation and built packages without a provider key.

[Contribution guide](CONTRIBUTING.md) · [Report a bug](https://github.com/hexybot/hexybot/issues/new?template=bug.yml) · [Propose a workflow](https://github.com/hexybot/hexybot/issues/new?template=feature.yml) · [Report a vulnerability privately](SECURITY.md) · [Artwork](assets/README.md)

## License

HexyBot is source-available under the [HexyBot Community License 1.0](LICENSE). Anyone can use, modify and self-host it for free, including inside a business. Keep the HexyBot name, logo and attribution in forks. Selling HexyBot or offering its features to paying customers, even inside a larger platform, requires separate written permission.

You can sell software you build or review with HexyBot. [See examples for teams, consultants and fork maintainers](docs/licensing.md).
