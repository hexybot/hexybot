# Contributing to HexyBot

New here? Try the [offline example](README.md#try-it-offline), correct a confusing step in a guide or [write a test for a missed bug](#reproduce-an-offline-finding). Small fixes can go straight to a pull request.

For larger changes, check the [roadmap](ROADMAP.md) and [open issues](https://github.com/hexybot/hexybot/issues) first. Use the [issue forms](https://github.com/hexybot/hexybot/issues/new/choose) to agree on the outcome with a maintainer before you start. If someone is already working on it, ask where you can help. [Report vulnerabilities privately](SECURITY.md).

Contributions to the public project are offered under [AGPL-3.0-only](LICENSE). See the [license guide](docs/licensing.md).

## Set up once

Use Node 24 and Git with symbolic links enabled. If you don't have write access, [fork HexyBot](https://github.com/hexybot/hexybot/fork) and clone your fork. Start a topic branch from the latest upstream `main`.

From the checkout, run the following commands or use the [Bun or pnpm equivalents](docs/review.md#build-once). No provider account or model key is needed.

```sh
npm ci --ignore-scripts
npm run check
```

The check builds and tests the CLI and standalone Action. Edit [AGENTS.md](AGENTS.md) to change the shared agent instructions. `CLAUDE.md`, `GEMINI.md` and `QWEN.md` are relative symlinks to it.

## Reproduce an offline finding

If you're new to the codebase, try the [sorting example](README.md#try-it-offline). Then open [the evaluation cases](scripts/eval.ts) and look for `numeric-sort`. The example has two parts, a line that should trigger the rule and a similar line with a comparator that should pass.

1. Pick a small JavaScript or TypeScript example. Add the buggy line and expected rule to `regressions` or add a false alarm to `clean`. Use synthetic names and values.
2. Run `npm run test:eval` to reproduce the miss or false alarm. A change to the scanner belongs in [the quality module](src/quality/index.ts). Test both the bug and a nearby valid case.
3. Run the evaluation again. Expect `detected` to match `seeded`, with zero `unexpected` findings and zero `providerCalls`. Run the full checks before opening a PR.

For a guide change, start with `npm run docs`. Add new guides to the [documentation index](docs/README.md) and try the commands from the directory the instructions specify.

## Make one change

1. For a behavior change, start with a failing test. Use synthetic inputs, temporary Git repositories and fake connectors. Keep credentials, private prompts, raw logs and customer data out of commits and public discussions.
2. Implement one outcome and update the guide and examples. Label proposals clearly. If the change introduces a side effect, test what happens with stale input or missing permission.
3. Run `npm run format` and inspect the diff. Stage new files so the link checker sees them. Run `npm run check`. For workflow changes, also run [actionlint](https://github.com/rhysd/actionlint).
4. Include any rebuilt `dist/action` changes with their sources. For dependency updates, keep `bun.lock`, `package-lock.json` and `pnpm-lock.yaml` in sync. Review `git diff --cached` and run `git diff --cached --check` before committing.

For a new engineering capability, document the public installation path
and test it from the public checkout with operator-supplied configuration and
synthetic dependencies. Keep [HexyBot Cloud service operations](docs/deployment-options.md)
outside that path.

## Commits and pull requests

Keep each commit focused. Use a short imperative summary for commits and PR titles, such as `Skip renamed instruction files during review`. A prefix like `fix(review):` is optional. Use the body to explain why the change matters when the diff alone leaves that unclear.

Open a pull request against `main` using the [PR template](.github/pull_request_template.md). Link related public issues with `Refs #123`. Include the checks you ran, any gaps and how to roll back changes that affect operators. Ask a maintainer to review permission, workflow and dependency changes.

In review, point to the code or a reproducible example. Explain the impact, distinguish blockers from suggestions and give the author room to respond. Rerun affected checks after revisions.

## Finish a task

A repository change is done when it has merged into the target repository’s `main` and any unused task branches are cleaned up.

Run CI and reviews in parallel. If you own the merge, keep each PR under review until it merges or closes. In T3 Code, set the PR watch to `until: "merged"`. On each notification and before switching tasks, check the current head, checks, approvals and unresolved feedback for each PR you own. A PR with no required checks still needs its project checks inspected.

Give optional automated reviewers up to five minutes from the latest push. Decide as soon as they have all finished or skipped. A completed, failed or skipped job needs no further wait. Inspect failures and address relevant findings before merging. If a reviewer is still running, report its name and the deadline. Only a new push restarts the window. If HexyBot’s own review is pending, keep waiting for it unless the PR fixes a bug in HexyBot. Skip optional reviewers that report an exhausted quota immediately. Once the applicable wait ends, merge when authorized and all required checks and approvals have passed. Report skipped or pending reviews, then assess late feedback and address relevant findings in a follow-up.

1. Follow the PR through review and CI. Fix failures, resolve feedback and rerun the affected checks. If a required approval or permission is missing, report the blocker and keep the task open.
2. Merge when authorized and required checks and reviews pass. Confirm GitHub shows the PR as merged. Use `git remote -v` to find the target repository. For a fork, `origin` usually points to your own copy. Run `git fetch <target-remote-or-url> refs/heads/main`, then `git merge-base --is-ancestor <merge-result-sha> FETCH_HEAD` with the resulting commit from GitHub. Proceed only if both commands succeed.
3. Compare both local and remote branch tips with the PR head at merge time. Keep branches and worktrees with uncommitted changes or new unmerged commits until that work is merged, transferred or explicitly discarded by its owner. Preserve any branch or worktree another session or contributor is using. Keep branches targeted by open PRs until those PRs close or you verify their new bases.
4. Remove the task’s clean, unused temporary worktree and delete only its verified, unused local and remote branches. Confirm no open PRs or unused branches remain for the task. Report the PR link, merge commit, checks, risks and the reason for any retained branch.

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
