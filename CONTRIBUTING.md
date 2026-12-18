# Contributing to HexyBot

Read the [roadmap](ROADMAP.md) before starting a large change. Use the [issue forms](https://github.com/hexybot/hexybot/issues/new/choose) for reproducible problems and feature proposals. For sensitive reports use [private disclosure](SECURITY.md). Contributions are offered under the [HexyBot Community License 1.0](LICENSE). Review the [rules for forks, attribution and paid access](docs/licensing.md). Please discuss substantial code contributions with a maintainer before submitting them.

## Set up once

Use Node 24, Git, a checkout with symbolic links enabled and [Bun, pnpm or npm](docs/review.md#build-once). The workflow linter is [actionlint](https://github.com/rhysd/actionlint). Start with `bun install --frozen-lockfile --ignore-scripts` or the matching frozen install for your package manager. Run `bun run check`, `pnpm run check` or `npm run check`. These commands build the CLI and standalone Action and exercise the generated output. Commit changes to `dist/action` with their sources. Keep all three lockfiles current when changing dependencies. There are no model keys or accounts to configure for development.

## Reproduce an offline finding

If you're new to the codebase, try the [sorting example](README.md#try-it-offline). Then open [the evaluation cases](scripts/eval.ts) and look for `numeric-sort`. The example has two parts, a line that should trigger the rule and a similar line with a comparator that should pass.

1. Pick a small JavaScript or TypeScript example. Add the buggy line and expected rule to `regressions` or add a false alarm to `clean`. Use synthetic names and values.
2. Run `npm run test:eval` to reproduce the miss or false alarm. A change to the scanner belongs in [the quality module](src/quality/index.ts). Test both the bug and a nearby valid case.
3. Run the evaluation again. Expect `detected` to match `seeded`, with zero `unexpected` findings and zero `providerCalls`. Run the full checks before opening a PR.

For a guide change, start with `npm run docs`. Add new guides to the [documentation index](docs/README.md) and try the commands from the directory the instructions specify.

## Make one change

1. Name the user outcome, exclusions and test that will prove it. Decide which boundary changes, if any, including credentials, network access, repository writes and spending. For small documentation corrections, a PR description is enough.
2. Start a topic branch from current main. For a bug, reproduce it in a deterministic failing test. Use synthetic inputs, temporary Git repositories and fake connectors.
3. Implement the smallest complete change. Update the relevant guide and examples. Keep unshipped commands labeled as proposals. Add negative tests for stale input and missing permission whenever introducing side effects.
4. Run `npm run format` and inspect the diff. Stage new files for the tracked-file link checker. Run `npm run check` and `git diff --check`. Run `actionlint` for workflow changes. Do not use real tenant data or provider secrets in tests.
5. Open a focused PR using the template. Describe the result, verification gaps and rollback. Ask a maintainer to review permission, workflow and dependency changes. Resolve feedback and rerun affected checks before merging.

## Local commands

| Command                    | Purpose                                                                                       |
| -------------------------- | --------------------------------------------------------------------------------------------- |
| `npm run check`            | Run formatting and lint checks, type checking, tests and documentation validation             |
| `npm run format`           | Apply Biome fixes, then review the working tree                                               |
| `npm run typecheck`        | Check TypeScript without emitting files                                                       |
| `npm test`                 | Run the Node test suite directly on TypeScript                                                |
| `npm run docs`             | Lint Markdown and check relative links, images, JSON examples, YAML syntax and agent symlinks |
| `npm run minutes -- 15 70` | Estimate rounded runner usage for two job durations                                           |
| `npm audit`                | Check locked dependencies against the live advisory feed                                      |

The local link checker uses tracked paths with exact case. It skips external URLs and does not validate remote pages or heading fragments. On systems that cannot create symlinks, use a Linux checkout or enable symlink support before cloning.

## Keep CI small

The [Checks workflow](.github/workflows/checks.yml) runs on PRs, main and manual dispatch. It cancels obsolete runs, uses read-only repository access and installs locked packages without lifecycle scripts. Keep diagnostics in one job unless isolation or platform requirements justify splitting work. Dependabot checks npm and Actions weekly. Group routine updates, inspect lockfile changes, check pinned action commits and keep major upgrades separate.

The temporary KaTeX override keeps the Markdown linter on a patched transitive dependency. Revisit it when the math extension accepts a patched version directly. Run the full docs suite on dependency upgrades.
