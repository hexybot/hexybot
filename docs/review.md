# Review code with HexyBot

The preview runs from source or as a pinned GitHub Action. Both paths select bounded text changes, ask for concrete regressions and reject findings that cite anything outside the added lines. They cannot approve a PR, edit files, invoke tools or run project tests.

## Optional caller context

[Connect a portable Gortex map](quality.md#automatic-caller-selection) to include
up to eight caller hints in a review. Preview the selected metadata locally
with `review --staged --dry-run --graph /trusted/review.json --json`. All
selected reviewers may receive this metadata. Leave the setting unset for
diff-only review.

## Inline GitHub reviews

The default is one PR conversation comment. With an installed GitHub App that has pull request write access, set the repository variable `HEXYBOT_INLINE_BOT_ID` to the numeric user ID of your App bot. For example, run `gh api 'users/hexybot%5Bbot%5D' --jq .id` for the HexyBot App. Substitute your own App slug for a private installation. The App ID and installation ID are different numbers.

Solo, council and team reviews use one advisory GitHub review with up to three threads on added lines. High and medium severity locations take priority. Low severity suggestions stay in the summary, even on a shared line. Findings on the same line share a thread. Remaining findings stay in the review body. Empty reviews use the ordinary conversation comment. Remove the variable to switch back.

The publisher verifies the head again before submitting. After an uncertain response it looks for the same bot user, commit and command marker. A failed confirmation stops the job. Check the actual review and configured bot identity before requesting another review.

## Build once

Use Node.js 24 and Git. Clone [HexyBot](https://github.com/hexybot/hexybot) and choose one package manager. All three commands build the same CLI and standalone Action. No global package or cloud account is required.

| Manager | Install                                           | Build            | Verify           |
| ------- | ------------------------------------------------- | ---------------- | ---------------- |
| Bun     | `bun install --frozen-lockfile --ignore-scripts`  | `bun run build`  | `bun run check`  |
| pnpm    | `pnpm install --frozen-lockfile --ignore-scripts` | `pnpm run build` | `pnpm run check` |
| npm     | `npm ci --ignore-scripts`                         | `npm run build`  | `npm run check`  |

From the HexyBot checkout, save the executable location in your current shell.

```sh
export HEXYBOT="$PWD/dist/cli.js"
node "$HEXYBOT" doctor
```

Change to the Git repository you want to review. Stage a change with Git, then preview the exact selected files, unified hunks and added line numbers offline.

```sh
node "$HEXYBOT" review --staged --dry-run
node "$HEXYBOT" review --staged --dry-run --json
```

The JSON preview includes source code. Keep it out of public logs. An empty index is a successful preview. A live review with no eligible changes exits before calling a provider. Staged changes may differ between preview and submission, so rerun the preview if you edit the index.

## Pick a provider

Live reviews send selected source to a third party and can consume your subscription or API budget. Use a trusted local checkout and a provider approved for that code. [Browse additional Pi API-key providers and model profiles](orchestration.md#additional-pi-models). Credentials and access are yours. HexyBot never switches providers on failure.

### Local Codex login

See the [Codex operator guide](codex.md) for enrollment, a synthetic live test and recovery.

On a personal macOS or Linux machine, run the following in an interactive terminal with CI mode off. Follow the device sign-in prompt. Your account must allow device login. The [Pi model library](https://github.com/earendil-works/pi/tree/main/packages/ai) handles Codex authentication and model requests.

```sh
node "$HEXYBOT" login codex
node "$HEXYBOT" review --staged --provider codex
node "$HEXYBOT" logout codex
```

The default is `gpt-6.1-terra`. Override it with `--model` using an ID in the installed Pi catalog available to your account. The CLI keeps a separate refreshable login in `~/.hexybot/codex.json`, a plaintext file with mode `0600` in a private directory. It does not reuse another tool's login. Logout deletes that file. To revoke an exposed credential, also revoke access with the provider. A crashed process may leave `~/.hexybot/codex.lock`. Remove the empty lock directory only after confirming no other review or login is active.

#### Unattended staged reviews on a private host

Use a persistent, single-owner macOS or Linux host. Only enrollment needs a terminal.

1. SSH into the host with a terminal as the account that will run reviews. Set `HEXYBOT` as in [Build once](#build-once) and run `node "$HEXYBOT" login codex`. Complete the device prompt in your own browser on another machine. Keep the code out of logs. Leave the session logged in.
2. Configure the scheduler with the same user, a writable persistent home, Node 24 and the absolute CLI path. Run the following from the repository with changes already staged.

   ```sh
   node "$HEXYBOT" review --staged --provider codex --json </dev/null
   ```

3. Serialize reviews per account. Pi can refresh an expired access token and HexyBot saves the updated credential. If authorization is revoked or refresh fails, stop the job and repeat enrollment. `doctor` checks file presence only. Live refresh verification remains open.

Keep the home directory outside checkouts and inaccessible to untrusted jobs. The unnamed login covers local staged reviews only. [Named encrypted logins](providers.md#enroll-codex-on-a-private-gateway) support ordered fallback and separate gateway enrollment. HexyBot rejects it when `CI` or `GITHUB_ACTIONS` is set, including on self-hosted Actions runners. For hosted automation use an installation-specific [OpenAI API key](#command-code-or-openai-api) following [OpenAI’s automation guidance](https://developers.openai.com/codex/auth/).

### Command Code or OpenAI API

Inject the key through your shell's secret manager. Keep it out of arguments and the target repository. Use one of these routes.

| Provider                                                                                                     | Environment variable | Default model                |
| ------------------------------------------------------------------------------------------------------------ | -------------------- | ---------------------------- |
| [Command Code](https://commandcode.ai/docs/provider)                                                         | `CMD_API_KEY`        | `deepseek/deepseek-v4-flash` |
| [OpenAI](https://developers.openai.com/api/reference/resources/chat/subresources/completions/methods/create) | `OPENAI_API_KEY`     | `gpt-5-mini`                 |

```sh
node "$HEXYBOT" review --staged --provider command-code
node "$HEXYBOT" review --staged --provider openai --model gpt-5-mini --json
```

Each Command Code review uses a new session ID. The CLI makes a single model request with a 90-second deadline, requesting up to 4,096 output tokens. Actual limits and costs depend on your provider. Set spending limits there. There is no shared daily budget ledger in this preview.

## Install in a GitHub repository

1. In a target repository you administer, copy [review.yml](../examples/review.yml) to `.github/workflows/hexybot.yml`. Alternatively, from the target repository root, run `node "$HEXYBOT" init --github --dry-run` and then `node "$HEXYBOT" init --github`. The installer only writes the workflow, refuses existing files and does not push.
2. Read the workflow and review its pinned [Action](../action.yml). Use the same full commit SHA in all three jobs. The target repository needs no checkout step, local Node installation or package manager.
3. In **Settings → Secrets and variables → Actions**, [enroll this repository](#repository-enrollment) and configure the protected environments below. In `hexybot-reason`, add the environment secret `HEXYBOT_MODEL_KEY` for Command Code. For OpenAI, use an OpenAI key instead and set the **variable** `HEXYBOT_PROVIDER` to `openai`. Set `HEXYBOT_MODEL` to override the default. Keep personal Codex logins off hosted runners. Choose repositories where people who can edit workflows are trusted with this secret.
4. Merge the reviewed workflow onto the default branch. On an open, same-repository PR targeting that branch, post a new standalone comment containing exactly `/hexybot review` or `@hexybot review`. Use the conversation tab. To choose another provider or model, [configure named profiles](orchestration.md#choose-the-model-by-task). The requester needs write or admin access.
5. Look for the **HexyBot review** run and an advisory comment from `github-actions[bot]`. Findings include the path, added line, severity, evidence and suggestion. Some models may return invalid JSON. A failed request never becomes a positive review.

The workflow ignores unrelated comments. It rejects forks, edited commands, bots, unauthorized users and reruns. To request a fresh review, post a new command. New commands may incur another charge. If the base, head or authorization changes during review, publication stops. Inspect the run before retrying. To disable it, disable the workflow in Actions, cancel outstanding runs and remove the secret.

### Why three jobs?

- **Prepare** uses read permissions to verify the request and fetch the PR files via GitHub's API. It never checks out the contributor's code.
- **Reason** has the model key and no GitHub repository permissions. It returns structured findings. The model receives the selected patches, paths and line numbers.
- **Publish** has issue-comment write access and no model key. It fetches the diff again, verifies the run and snapshot, checks every finding, rechecks authorization and looks for a matching bot comment before posting.

Treat workflow outputs and logs as readable by anyone with Actions access. Base64 encoding is transport only. Review within a single repository whose GitHub audience is allowed to see the diff. Each job can incur a rounded runner-minute charge. See [runner choices](runners.md).

## Scope and failure behavior

The reviewer rejects changes over 100 files. It selects at most 48 KiB of serialized file records and accepts up to 10 findings. Binary data, missing or incomplete patches, deletion-only files, common credential paths and text matching secret patterns are excluded. Local extraction also skips symlinks and submodules. These filters can miss secrets or omit safe files. Review the preview before sending sensitive code.

A zero finding count applies only to the reviewed lines. No repository-wide reasoning, automatic merge or build verification is implied. Exit codes are `0` for an advisory result or successful preview, `1` for operational failure and `2` for invalid arguments.

The test suite uses synthetic repositories, mocked providers and simulated GitHub requests. Test with a disposable private PR and an approved low-budget account before broader rollout. Report failures without sharing raw credentials or private diffs.

HexyBot uses its offline Action in its own Checks workflow. The job summary reports the committed JavaScript and TypeScript changes it scanned and any exclusions. Maintainers can request a separate AI review on an eligible PR.

### Publish as a GitHub App

The review workflow runs on GitHub-hosted runners. Keep the App webhook disabled for this setup. Install an App you administer on the target repository with Pull requests write permission. Set the Actions variables `HEXYBOT_APP_ID` and `HEXYBOT_INSTALLATION_ID`, and the Actions secret `HEXYBOT_APP_PRIVATE_KEY`. Only the publish step receives the key. It mints a token for issue comments on the current repository after rechecking the review, then revokes the token. Keep the workflow and default branch under trusted maintainer control.

In HexyBot’s repository, run **HexyBot App credentials** from the default branch to check token issuance and revocation. This check makes no model calls and posts no comments. A real PR review remains an explicit maintainer command.

### Protect review credentials

Before enabling events, create these GitHub environments and restrict
deployment branches to the default branch only. Do not allow matching tags.
Environment names in YAML do not configure protection rules. Remove
duplicates from repository and organization secrets after migration.
Protect changes to workflows with independent approval.

| Environment     | Credentials                                                             |
| --------------- | ----------------------------------------------------------------------- |
| hexybot-prepare | Read-only organization policy token when configured                     |
| hexybot-reason  | Selected provider keys only                                             |
| hexybot-publish | Same policy token and optional App private key                          |
| hexybot-triage  | Separate model key and optional App key only if issue triage is enabled |

See [organization policy](authority.md) for variable names, bot identity
and grants. Keep triage disabled if combined access is inappropriate.
Other workflow templates need their own credential restrictions.

### Repository enrollment

[Configure PR authority](authority.md) before testing reviews. Other people’s PRs
require an explicit organization review grant.

The updated automation workflows require the Actions variable
`HEXYBOT_REPOSITORIES`. Set it to a JSON array of quoted numeric owner and
repository ID pairs, for example `["12/42","12/57"]`. Use the IDs returned by
`gh api repos/OWNER/REPO --jq '[.owner.id, .id]'`. Use one pair for a pilot.
An absent variable skips these jobs. A malformed value can fail the workflow.
A repository transfer requires enrollment under the new owner.

Before replacing an older workflow, set the variable and confirm its pinned
commit is available. Old workflow copies have no such gate. Remove a pair to
stop future runs and cancel pending runs separately. Actions variables are
snapshots and administrators can edit workflows. Restrict organization secrets
to selected repositories, protect workflow changes and choose **Only select
repositories** for any App installation. Restrict who can change these settings.

For a first private pilot use only review.yml and a repository-specific key.
Leave issue triage off and omit draft, maintenance and deployment workflows.
Enrollment is an outer gate. Each capability still requires its own policy.
Project checks and the manual runner probe are independent of enrollment.
The self-hosted gateway enforces its own installation and repository policy. Confirm
provider approval for private diffs before enabling reviews. Test a second
unenrolled repository with synthetic data. Verify zero inference and publication
there. [Optional feedback guidance](quality.md#repository-learning) is scoped
to the same numeric identities.

## Runtime compatibility

Node 24 and 26 are supported for the CLI. Use Node 24 for release builds and
the JavaScript Action. CI also verifies a frozen npm install, full checks and
the generated Action on Node 26. The build target and Node types stay at 24
so both runtimes can execute the same distribution.

## Disposable GitHub API pilot

Use a dedicated private sandbox with no open issues or PRs, no other users
making changes, and no automatic workflows that can spend money or deploy.
Use a dedicated user token in `GH_TOKEN` restricted to that sandbox. Run
`node scripts/pilot.ts /private/scope.json /private/new.jsonl --create-and-close`
from trusted source. This explicitly creates a real issue or draft and tests
readback and cleanup. It does not invoke a model or verify review quality.

Use a trusted local JSON object with `repo` (owner/name), numeric `repoId`,
numeric authenticated user ID `actor` and `kind` set to `issue` or `pr`.
For a draft, also supply an existing synthetic branch `branch` such as
`test/hexybot-1234` and its exact 40-character commit SHA in `head`.
The branch is left untouched.

Keep the private receipt outside the checkout. It records the random run ID,
artifact identity and outcome. Cleanup runs even after failed verification.
It only considers the artifact created by this invocation. Unexpected comments,
reviews, assignments or identity changes stop cleanup. A final read checks
closure and an empty open inventory. Inspect the receipt and live state after
any incomplete run, including process termination or a lost creation response.
Never close work based on a title alone. GitHub reads and writes are separate
operations, so concurrent changes cannot be excluded by the API check alone.

For a stopped process with an intact private creation receipt, run
`node scripts/pilot.ts /private/scope.json /private/new.jsonl --recover`.
This rechecks identity and eligibility and only attempts cleanup. It never
creates work or claims a successful verification. Readback may retry briefly
while GitHub updates the inventory. A missing creation ID, malformed receipt
or completed cleanup stops recovery. Keep earlier verification records.

For the private synthetic review fixture use `--review-and-close` on a
draft whose `fixture.ts` line 1 calls Math.max instead of Math.min and
whose proposed `hexybot.json` must be excluded. The authenticated pilot
user posts the request and response. It uses live GitHub with a local
synthetic engine and simulates revocation at publication. Only exact
unchanged comments recorded by that invocation are allowed during cleanup.
Interrupted runs with comments require manual reconciliation.

### Evaluate reminders

Run `hexybot evaluate-learning OWNER_ID REPO_ID TRIAL.json` with a private
object containing `training` (the normal learning input) and `holdout`.
Use separate PRs reviewed twice with a fixed model and revision. Each
holdout row has ownerId, repoId, pr, baseline and guided. Both runs
contain integer counts for findings, accepted, falsePositives, duplicates
and costMicros in the same currency. Record adjudicated outcomes. The
command checks overlap and scope and reports paired totals. It does
not invoke a provider or establish that the reviewers were blinded.

## Automatic reviews

Install the updated [review template](../examples/review.yml) after publishing
its pinned revision. Leave `HEXYBOT_AUTO_REVIEW` unset for comment requests
only. Set it to `ready` for open, non-draft PRs on creation or on becoming
ready. Use `all` to include new pushes. An organization can share the variable
with selected repositories. Existing enrollment and review grants still apply.

The template runs `pull_request_target` from the trusted branch. Never change
the pinned checkout to the PR head or execute PR code. The sender must be a
human with current write or admin access. Forks, drafts, non-default targets,
reruns and stale heads are ineligible. Some events can fail authorization
before inference. Disable automatic review by removing the variable.

On a push, HexyBot looks for an automatic bot review of the previous head on
the same base. For a forward comparison with fewer than 300 returned files,
it reviews the current PR diff for files touched by that push. Other pushes
get the full eligible diff when the comparison is unavailable due to history
or size. API errors stop the run. Manual reviews always use the full scope.

Automatic inline reviews attach a fingerprint to each finding. On a push,
HexyBot checks up to 500 GitHub review threads for matching root comments
from the configured bot on the current right-side line. GitHub can move
that line as the PR changes. The title, severity, evidence, suggestion and
replacement must still match. Open repeats are counted in the summary.
Resolved repeats appear there in full for human review. HexyBot never
resolves or reopens threads. Outdated threads, older comments without
fingerprints and histories over the limit cannot suppress findings.
A failed thread lookup stops publication.

Inline mode can include an applicable single-line replacement supplied by the
model. Only the first finding in an inline thread can propose a replacement.
Review the code before applying it. HexyBot does not execute or test the suggestion.

Automatic reviews also compare normalized title terms, including a small
local vocabulary of common programming synonyms. A match on the same line
or in an outdated thread in the same file adds a discussion hint. Similarity
alone never suppresses a finding or changes a thread.
