# Review code with HexyBot

[Documentation](README.md) · [Local setup](#build-once) · [GitHub setup](#install-in-a-github-repository) · [Troubleshooting](#troubleshooting)

Start with an offline preview to see which files, hunks and added lines HexyBot selects. A live review asks a model for regressions in that selection. HexyBot rejects findings outside the added lines. A review leaves your code unchanged and never approves a PR. [Verified drafts](drafts.md) have a separate workflow and permissions.

Complete reviews with mixed changes show eligible added lines grouped by path. Generated directories and filenames take precedence over docs, then test paths. Other additions include source and configuration. These estimates describe the selected diff and cannot establish test execution or coverage. Compact summaries omit the breakdown.

Choose a [voice for reviews and triage](communication.md) with `HEXYBOT_PERSONALITY`. Friendly is the default. A skipped review names the omission, and a runtime-only check leaves the rest of the diff explicitly unreviewed.

Add [optional review context](knowledge.md) to check library documentation, search approved providers or include a team skill. Preview selected sources offline before enabling live calls.

Use [compliance review](compliance.md) to opt a repository into framework-specific code and documentation feedback.

Use `hexybot doctor --json` to read local provider configuration status in a
script. It reports the Node version, Codex login file presence and whether
Command Code, OpenAI and Pi API keys are configured. The check stays offline and prints no credentials.

## Command feedback

On a PR, comment `/hexybot review` or `@hexybot review`. Human maintainers can
also use `/hexbot` or `@hexbot` with the same commands, including a configured
review profile. The four prefixes also work with `handle` and issue `triage`.
Peer bots keep their existing exact command allowlists.

With the updated workflow, GitHub Actions puts 👀 on the review command
or, for an automatic review, on the PR itself. It reacts to a command with
👍 when the review workflow publishes successfully, or 😕 if preparation,
reasoning or publication fails. At publication it removes only the 👀 added
by this run. Automatic reviews leave no outcome reaction on the PR. If a new
push cancels a review before publication, a cleanup job tries to remove that
run’s 👀 by ID. Forced cancellation can still leave it behind. A successful
run can report incomplete coverage. Read the report for skipped files and
findings. A 403 when posting the initial reaction produces a warning and
leaves the review running. Reactions never approve changes. Set `HEXYBOT_REACTIONS=false`
to disable them.

If a manual review stops in preparation, open the **issue_comment** run in
Actions. Check the named authorization step and the current PR base before
sending a new command. Rerunning a previous attempt skips preparation.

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

Both previews include source code. Keep them out of public logs. In the JSON output, inspect `snapshot.files` for hunks and allowed line numbers and `snapshot.skipped` for exclusions. To check a few common JavaScript and TypeScript mistakes locally, run [`node "$HEXYBOT" analyze --staged`](quality.md).

`doctor` reports the Node version, local Codex login file presence and whether the Command Code and OpenAI key variables are set. It makes no provider calls and cannot confirm access. Use `node "$HEXYBOT" --help` to see the commands in this build.

An empty index is a successful preview. A live review with no eligible changes exits before calling a provider. Staged changes may differ between preview and submission, so rerun the preview if you edit the index.

## Pick a provider

Live reviews send selected source to a third party and can consume your subscription or API budget. Use a trusted local checkout and a provider approved for that code. [Browse additional Pi API-key providers and model profiles](orchestration.md#additional-pi-models). The single-provider CLI commands below stop on failure. The gateway has separate [fallback settings](providers.md#rate-limits-and-backup-models).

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

Keep the home directory outside checkouts and inaccessible to untrusted jobs. The unnamed login covers local staged reviews only. HexyBot rejects that login when `CI` or `GITHUB_ACTIONS` is set, including on self-hosted GitHub Actions runners. [Named encrypted logins](providers.md#enroll-codex-on-a-private-gateway) support ordered fallback and separate gateway enrollment. For automation in GitHub Actions use an installation-specific [OpenAI API key](#command-code-or-openai-api) following [OpenAI’s automation guidance](https://developers.openai.com/codex/auth/).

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

## Optional caller context

[Connect a portable Gortex map](quality.md#automatic-caller-selection) to include
up to eight caller hints in a review. Preview the selected metadata locally
with `review --staged --dry-run --graph /trusted/review.json --json`. All
selected reviewers may receive this metadata. Leave the setting unset for
diff-only review.

## Existing PR feedback

During GitHub review preparation, HexyBot makes a single short lookup for
recent PR comments, review summaries on the current revision and open inline
threads on the selected changed lines. It sends bounded excerpts from human
and automated reviewers to the configured model alongside the diff. Treat PR
discussion as model input when deciding what to share on a private repository.

The model checks the selected excerpts against the patch and uses them to
avoid repeating confirmed findings described in those excerpts. Comments
cannot expand review coverage or grant permissions. HexyBot continues if feedback is absent or unavailable.
Feedback posted after preparation can be considered on the next normal review.
Runtime compatibility findings come from the deterministic compatibility check
and are reported independently of PR discussion.

## Install in a GitHub repository

Use the [review template](../examples/review.yml) in a disposable repository you administer. For the first test, request a single review on a synthetic PR. Leave automatic reviews, App credentials, issue triage and draft workflows disabled.

1. [Check the workflow version](#check-the-workflow-version). From the target repository root, inspect `node "$HEXYBOT" init --github --dry-run`, then run `node "$HEXYBOT" init --github`. Alternatively, copy the template to `.github/workflows/hexybot.yml`. The installer refuses to overwrite an existing file and never pushes it.
2. [Enroll the repository](#repository-enrollment) in **Settings → Secrets and variables → Actions → Variables**. Use numeric IDs. Enrollment decides which repositories may run the jobs.
3. [Choose which PRs can be reviewed](authority.md#who-may-do-what). For a human-authored PR, grant `review: true` in the organization's protected policy. Without an organization token, only the configured bot's own managed draft branches are eligible. A maintainer's write access alone is insufficient.
4. [Protect the environments and add secrets](#protect-review-credentials). For Command Code, put a budget-limited key in `HEXYBOT_MODEL_KEY` in `hexybot-reason`. For OpenAI, put an OpenAI key there and set the repository variable `HEXYBOT_PROVIDER` to `openai`. Use `HEXYBOT_MODEL` for an optional model override. Keep personal Codex logins off hosted runners.
5. Review the permissions and merge the workflow to the protected default branch. Open a PR from the same repository targeting that branch. A human with write or admin access should post a **new conversation comment** containing exactly `/hexybot review` or `@hexybot review`.
6. In Actions, open **HexyBot review**. Expect `prepare`, `reason` and `publish` to succeed, then one advisory comment by `github-actions[bot]`. Check its revision, selected files and findings. Finish the [private pilot checks](readiness.md) before expanding access.

Forks, edited commands, bot requests and reruns are ineligible. A changed base, head or authorization stops publication. Check for an existing comment before posting a fresh command, which can incur another charge. To stop reviews, disable the workflow, cancel pending and running jobs, and remove its credentials.

### Check the workflow version

Development branches can reference commits that only exist locally. In the template you plan to install, find the full SHA after `hexybot/hexybot@` or the checkout `ref` for `repository: hexybot/hexybot`. With an authenticated GitHub CLI, replace `FULL_SHA` with that value.

```sh
gh api repos/hexybot/hexybot/commits/FULL_SHA --jq .sha
```

Confirm GitHub returns the same SHA and inspect the [Action entry point](../action.yml) and bundled code at that revision. If the commit is unavailable, wait for a published revision containing the required controls. Keep all HexyBot steps in the review template, including optional Pi checkouts and issue triage, on the same reviewed commit. Keep third-party Actions on their own pins.

### Repository enrollment

The automation templates check the Actions variable `HEXYBOT_REPOSITORIES`. For one pilot, replace `OWNER/REPO` and copy the entire JSON array this command prints.

```sh
gh api repos/OWNER/REPO --jq '["\(.owner.id)/\(.id)"]'
```

For owner ID `12` and repository ID `42`, the result is `["12/42"]`. A second repository might give `["12/42","12/57"]` after combining both pairs. Use the same IDs in the [organization policy](authority.md). A missing variable skips the jobs. Malformed JSON can fail the workflow. A transfer requires enrollment under the new owner.

Older workflow copies may lack this check. Set the variable before upgrading and confirm an unenrolled repository makes no model call or comment. Remove a pair to stop future runs and cancel pending runs separately. Project checks and the manual runner probe run independently. The [gateway](gateway.md) uses separate installation policy.

### Protect review credentials

In **Settings → Environments**, restrict each environment to the protected default branch. Exclude tags. The names in YAML alone do not enforce branch restrictions. Limit who can change workflows, environments and policy. Remove duplicate repository or organization secrets after migrating them.

| Environment       | Environment secrets                                                                          | Purpose                                                            |
| ----------------- | -------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| `hexybot-prepare` | `HEXYBOT_ORG_READ_TOKEN` for organization policy                                             | Read policy and check the request                                  |
| `hexybot-reason`  | `HEXYBOT_MODEL_KEY` and any [named keys](orchestration.md#choose-the-model-by-task)          | Call selected providers                                            |
| `hexybot-publish` | Same `HEXYBOT_ORG_READ_TOKEN` for organization policy and optional `HEXYBOT_APP_PRIVATE_KEY` | Recheck access and publish                                         |
| `hexybot-triage`  | Separate `HEXYBOT_MODEL_KEY` and optional App private key                                    | Only for [issue triage](github-assistant.md#installation-settings) |

Give the policy token read-only access to the contents of the organization's `.github` repository. For a pilot on human-authored PRs, both `prepare` and `publish` need that token. Check the [review grant](authority.md) and provider approval for the selected code before you post a command. Leave triage off if a single job should never have both a model key and comment access.

### Why three jobs?

![Prepare reads GitHub, Reason gets the model key and Publish posts the checked result.](../assets/review-flow.svg)

`prepare` checks the request and fetches the PR files via GitHub's API. The workflow never checks out the contributor's code. `reason` receives the selected patches, paths, line numbers and any selected PR feedback and runs with `permissions: {}`. With a knowledge catalog, it uses the workflow token to confirm live repository metadata before a matched lookup. It cannot fetch repository contents or post comments. `publish` fetches the diff again, checks every finding, rechecks authorization and looks for an existing bot comment. It has no model key.

Treat workflow outputs and logs as readable by anyone with Actions access. Base64 encoding is transport only. Review within a single repository whose GitHub audience is allowed to see the diff. Each job can incur a rounded runner-minute charge. See [runner choices](runners.md).

### Publish as a GitHub App

The review workflow runs on GitHub-hosted runners. Keep the App webhook disabled for this setup. Install an App you administer on the target repository with Pull requests write permission. Set the Actions variables `HEXYBOT_APP_ID` and `HEXYBOT_INSTALLATION_ID`, and the environment secret `HEXYBOT_APP_PRIVATE_KEY` in `hexybot-publish`. Only the publish step needs the key for PR reviews. It mints a token for issue comments on the current repository after rechecking the review, then revokes the token. Keep the workflow and default branch under trusted maintainer control.

For an App token access error, Actions revisions with the permission diagnostic
list the requested permissions in the failed step. The revision pinned in the
review template prints the HTTP status. Check the App credentials and repository selection.
Ask the account owner to approve pending permissions in the App installation
settings, then post a fresh review command.

In HexyBot’s repository, run **HexyBot App credentials** from the default branch to check token issuance and revocation. This check makes no model calls and posts no comments. Leave automatic reviews off for the first trial.

## Read the review

**Summary by HexyBot** describes what changed in the reviewed files. It uses
the same model request as the findings. A council uses the first available
summary in reviewer order. A large review can show up to three distinct
points from successful batches. Missing or unsafe summaries are omitted.
Check the linked commit for the full diff.

### Add a summary to the PR description

Set the Actions variable `HEXYBOT_PR_SUMMARY=true` with the updated workflow
and a [GitHub App](#publish-as-a-github-app) with pull request write access.
HexyBot enables this in its own repository. Other installations default to
review text only. Set the variable to `false` to stop future description edits.

After an automatic review, HexyBot appends a marked section with a commit
link and labels partial coverage. Later full-diff reviews update that section
in place. Manual requests and incremental reviews leave the description
alone, so a summary of the latest push cannot replace the whole PR summary.
If the section was edited, duplicated or damaged, HexyBot skips the edit.
To let HexyBot recreate it, remove the whole section including its two
HTML comments.

The publisher checks the live body and revision again before writing and
sends a conditional update when a strong ETag is available. GitHub accepts
a full body for an edit. A simultaneous edit after the final read can race
the update. A failed edit leaves the published review in place.

### Findings and coverage

Start with the severity counts and the reviewed commit. Each displayed
finding has a title and a location. On GitHub, supported paths link to the
line on that commit, even if the branch moves later. Other paths appear as
escaped text. The severity label accompanies each color marker. In a review
with several findings, a table lists consecutive inline findings. **Inline
thread** points to the explanation on that line. **Inline suggestion** means
the thread also contains a proposed edit for that finding. Several findings
can share a thread. If the next explanation would make a thread too large,
it stays in the review body.

**Reviewed commit** opens the exact revision. Skipped reviews and runtime-only
checks label that link **PR commit**. **Files changed** and **Checks**
open the current PR and can reflect later pushes. For a complete review
spanning multiple categories, expand **Change walkthrough** to see counts of
files and added lines grouped by path. A test file in that table means its
changes were reviewed. Check CI for test results. A coverage note links to up to six skipped files in the PR diff when
their paths are safe to display. Other omissions are counted without exposing
sensitive names. Expand **Coverage details** for counts and other limits. A skipped or blocked review still explains why
it could not run.

In the review body, the first explanation, high severity findings and possible
recurrences stay open. Expand **Evidence and suggested fix** for other
explanations. Local staged reviews print the explanations directly. See the
[example PR review](communication.md#example-pr-review).

The summary counts findings after suppressing open repeats. It shows up to ten
in severity order. The size check includes reviewer details, compliance
feedback and space for the publication receipt. If the GitHub message is too
large, HexyBot removes links
and expandable formatting from the findings first, then reduces the number
shown if necessary. The summary reports the displayed and total counts when
they differ. No additional comments or model calls are needed.

## Inline GitHub reviews

The default is one PR conversation comment. With an installed GitHub App that has pull request write access, set the repository variable `HEXYBOT_INLINE_BOT_ID` to the numeric user ID of your App bot. For example, run `gh api 'users/hexybot%5Bbot%5D' --jq .id` for the HexyBot App. Substitute your own App slug for a private installation. The App ID and installation ID are different numbers.

Solo, council and team reviews use one advisory GitHub review with up to three threads on added lines. High and medium severity locations take priority. Low severity suggestions stay in the summary, even on a shared line. Findings on the same line share a thread. Remaining findings stay in the review body. Empty reviews use the ordinary conversation comment. Remove the variable to switch back.

The publisher verifies the head again before submitting. After an uncertain response it looks for the same bot user, commit and command marker. A failed confirmation stops the job. Check the actual review and configured bot identity before requesting another review.

## Automatic reviews

Install the updated [review template](../examples/review.yml) after publishing
its pinned revision. Leave `HEXYBOT_AUTO_REVIEW` unset for comment requests
only. Set it to `ready` for open, non-draft PRs on creation or on becoming
ready. Use `all` to include new pushes. An organization can share the variable
with selected repositories. Existing enrollment and review grants still apply.

On public repositories, GitHub blocks `pull_request_target` by default.
In **Settings → Actions → Policies**, scope an active event policy to only
`.github/workflows/hexybot.yml` and allow `pull_request_target` and
`issue_comment` for that workflow. GitHub's default public-repository restriction applies
to `pull_request_target`. The scoped policy leaves other workflows'
`issue_comment` triggers under their existing policies. Confirm that the installed workflow uses
pinned HexyBot code before enabling the event. A startup failure appears in
the run annotations before any job runs. Trigger a fresh eligible event to
verify the policy. See [GitHub's Actions policy guide](https://docs.github.com/actions/how-tos/administer/control-workflow-execution).

For an open, App-authored managed draft, set `HEXYBOT_BOT_ID` to the App's
numeric bot user ID and have a maintainer request `/hexybot review` on the
draft. Use an independent reviewer for any change request that can authorize
an automatic revision.

The template runs `pull_request_target` from the trusted branch. Never change
the pinned checkout to the PR head or execute PR code. The sender must be a
human with current write or admin access. Automatic events exclude forks,
drafts, non-default targets, reruns and stale heads. When the live head or
base differs from the event, HexyBot reads the PR once more after 750 ms.
Both commits must match the original event. A persistent mismatch stops
review before inference. Request a fresh review on the current revision
with `/hexybot review`. Disable automatic review by removing the variable.

On a push, HexyBot narrows to touched files only when the previous head has an
automatic review that recorded complete coverage on the same base and the
forward comparison returns fewer than 300 files. A scoped, skipped,
incomplete or older review without a coverage record leads to a full eligible
diff on the next push. API errors stop the run. Manual reviews always use the
full eligible diff.

Automatic inline reviews attach a fingerprint to each finding. On a push,
HexyBot checks up to 500 GitHub review threads for matching root comments
from the configured bot on the current right-side line. GitHub can move
that line as the PR changes. The title, severity, evidence, suggestion and
replacement must still match. Open repeats are counted in the summary.
Resolved repeats appear there in full for human review. HexyBot never
resolves or reopens threads. Outdated threads, older comments without
fingerprints and histories over the limit cannot suppress findings.
A failed thread lookup stops publication.

Inline mode can include a single-line replacement when the model quotes the
full added source line exactly. The publisher checks the quote again against
the reviewed revision. If the quote is missing or differs, the prose remedy
remains visible. Review the code before applying a suggestion. HexyBot does
not execute or test it. The internal source quote is omitted from comments.

Automatic reviews also compare normalized title terms, including a small
local vocabulary of common programming synonyms. A match on the same line
or in an outdated thread in the same file adds a discussion hint. Similarity
alone never suppresses a finding or changes a thread.

## Find a hosted review

Open the PR conversation and look for the current commit ID. With inline
reviews enabled, check the submitted review and its threads in **Files
changed** too. If you see an older commit, open **Actions → HexyBot review**
and check the run for the latest push.

A green `publish` job can mean that HexyBot posted a failure notice or a
partial result. Read the heading and coverage line before relying on it.

- **Review failed** links to the run. Open `reason` to distinguish a timeout
  from an output limit. Check for an existing review before requesting another.
- **Partial review** shows coverage gaps and next steps above the fold. **Selected** includes lines from
  batches that failed or were skipped. Those lines may have no result.
  **Reviewed** can still appear when a protected file was excluded.
- **Review skipped** means no eligible lines reached the reviewer.

Skipped files appear with reasons and links for up to six safe paths.
HexyBot counts additional or sensitive paths without revealing their names.
A credential pattern is a screening signal. TypeScript token declarations
and supported environment lookups can pass while literal values remain
excluded. Inspect flagged changes locally. For example, with Gitleaks
installed, run `gitleaks git --redact=100 --log-opts="origin/main..HEAD" .`
on a branch before merge. A clean scan cannot rule out every secret.
Never paste the flagged value into a comment.

## When a reviewer declines

The hosted Action treats an explicit provider refusal, a content filter stop
or a reviewer’s nonempty JSON `refusal` field as a blocked request. Access
denials and unrecognized responses have separate messages. The Action never
sends a blocked request to a recovery model. A refusal takes precedence over
an output limit. Providers that discard refusal metadata can leave only an
unclassified failure. Free text is never used as a policy decision.

Independent batches and council votes can still finish. A blocked council
member does not trigger the optional advisor. If the lead is blocked and a
second pass is required, peer candidates remain unverified and unpublished.
A team needs its final synthesis. Raw worker notes cannot become findings.

**Review incomplete** requires human review. The publisher rechecks the
authorized revision and runs the built-in offline rules on selected
JavaScript and TypeScript additions. Only rule names and counts appear in
the fallback summary. A scan with no matches adds no extra message. No checkout, dependency installation or execution of
PR code is required. A clean scan cannot mark the review complete.

Inspect the remaining changes on the named commit. For a permissions issue,
check the configured provider credentials. For a declined request, resolve
the concern with a maintainer. An authorized maintainer can resume with
`/hexybot review` after resolving the cause. This starts a fresh review
against the current head. Incomplete results never serve as a baseline for
skipping earlier changes.

The reason job logs a `review-request` JSON event with provider, model,
elapsed milliseconds and outcome per request. A response can still fail
schema validation. Events omit prompts, answers and provider error text.

## Scope and failure behavior

Offline CI review accepts up to 1,000 changed files, analyzes each JavaScript and TypeScript file with its own 48 KiB budget, and reports up to 50 findings in total. Repeated diagnostics share one suggested fix and list each affected location. The count includes every reported occurrence.

Staged and model reviews reject changes over 100 files. The reviewer selects at most 48 KiB of serialized file records and accepts up to 10 findings. Binary data, missing or incomplete patches, deletion-only files, common credential paths and text matching secret patterns are excluded. Local extraction also skips symlinks and submodules. These filters can miss secrets or omit safe files. Review the preview before sending sensitive code.

Hosted reviews show **Review skipped** when no files are eligible. A skipped file alone gets a note. Findings apply only to the reviewed
files. A credential pattern match can be a false positive. The note never
quotes the flagged line. Missing context and unverified candidates still
limit coverage. The review reports these gaps alongside any
verified findings. Context gap labels use fixed text. The patch parser checks
hunk completeness before sending eligible patches to the model.

Hosted adaptive reviews with a configured solo recovery scenario use that
scenario directly for eligible diffs over 12 KiB. The Action preserves the
original changed lines and groups related hunks into up to four batches, with
at most two requests running at a time. Very large hunks can be split at
line boundaries. Each batch asks for up to two findings and carries matching
caller hints. It omits prior PR discussion to keep the input focused.

The Action reserves one call per batch first. Within the router's budget
and four-call cap, a timed-out or truncated batch can retry once with the
same input and a one-finding limit. Successful batches are kept.
A batch that cannot fit or finish
leaves a coverage gap, and completed batches can still produce findings.
Batched reviews ask you to check interactions across batches because each
reviewer sees limited cross-file context. These reviews do not qualify for
incremental review based on full coverage. Small diffs, fixed routes, and
reviews with scoped knowledge or applicable compliance policy keep their
existing review path.

Hosted Command Code reviews using `deepseek/deepseek-v4.1-flash` send
`reasoning_effort: "off"` so the model can use the 8,192-token output budget
for review JSON. In a small live check with a synthetic prompt, the
[Command Code endpoint](https://commandcode.ai/docs/provider) reported zero
reasoning tokens with this setting. It still reported reasoning tokens with
DeepSeek’s native `thinking` toggle. This check does not measure review
quality or guarantee that every review fits.

If every batch hits the output limit, check the workflow pin before retrying.
A fresh review uses the same model settings unless the workflow or routing
has changed.

The initial adaptive solo request and each batch can run for up to 130 seconds
on this route. The solo recovery call retains its 90-second limit. Batches
and their retries share 260 seconds within the five-minute job. Call limits
stay unchanged.

If a hosted adaptive solo review hits its output limit or times out, the
Action can retry once on the approved solo recovery route, even if it is
the same route. The retry keeps the review input and asks for at most two
concise findings. It requires enough calls after reserving planner and Jev
calls. Truncated output is discarded.

If one hosted council reviewer fails, a valid response from another reviewer
can still produce an incomplete advisory review. If the reason job fails
entirely, the publisher can post a failure notice after rechecking the prepared
revision and permissions. Follow the notice link to that workflow run.
Use the reason job's sanitized diagnostic and request
a fresh review if needed. A failure notice records no coverage.

A successful review job can still have gaps. Check **Coverage details**
for omitted files or missing context. CI test results are in **Checks**.

GitHub PR reviews can read changes to `.github/workflows/hexybot.yml`
as untrusted diff text. The trusted workflow on the default branch still
controls the run. Proposed steps never run during review. Size limits,
sensitive content checks and line validation still apply. Renames, other
protected control files and draft editing permissions are unchanged.
A comparison of skipped workflow pins never grants review coverage.

For the optional status comment and animation controls, see [Job activity](communication.md#job-activity).

A zero finding count applies only to the reviewed lines. No repository-wide reasoning, automatic merge or build verification is implied. For local reviews the exit codes are `0` for an advisory result or successful preview, `1` for operational failure and `2` for invalid arguments.

The test suite uses synthetic repositories, mocked providers and simulated GitHub requests. Test with a disposable private PR and an approved low-budget account before broader rollout. Report failures without sharing raw credentials or private diffs.

HexyBot uses its offline Action in its own Checks workflow. The job summary reports the committed JavaScript and TypeScript changes it scanned and any exclusions. Maintainers can request a separate AI review on an eligible PR.

## Troubleshooting

| Symptom                                        | What to check                                                                                                                                                                                         |
| ---------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The preview says `No eligible staged changes.` | Run `git diff --cached --stat` in the target repository. Stage the intended file and inspect `snapshot.skipped` with `--dry-run --json`. Deletions alone have no added lines.                         |
| A local review stops before printing a result  | Run `node "$HEXYBOT" doctor`. Verify the selected provider, model access and key in this shell. For Codex, see [login recovery](codex.md#recover-or-disconnect).                                      |
| GitHub skips the jobs                          | Check the default branch workflow, [enrollment](#repository-enrollment), `HEXYBOT_REVIEW_MODE` and the exact comment. A reply in an inline thread does not trigger a conversation command.            |
| `prepare` fails                                | Check the [pinned commit](#check-the-workflow-version), same-repository head, default base, requester permissions and [PR grant](authority.md). For a managed draft, check the bot's numeric user ID. |
| `reason` fails                                 | Check the provider and selected secret in `hexybot-reason`, available quota and model name. Invalid or ungrounded output stops the review.                                                            |
| `publish` fails or the response is unclear     | Inspect existing comments and reviews first. Compare the current head, base and policy with the request. Check the publish environment and optional App identity before posting a new command.        |

Share only a synthetic reproduction, the failing stage and sanitized error text in a [bug report](https://github.com/hexybot/hexybot/issues/new?template=bug.yml). Use [private disclosure](../SECURITY.md) for security issues.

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

## Evaluate reminders

Run `node "$HEXYBOT" evaluate-learning OWNER_ID REPO_ID TRIAL.json` with a private
object containing `training` (the normal learning input) and `holdout`.
Use separate PRs reviewed twice with a fixed model and revision. Each
holdout row has ownerId, repoId, pr, baseline and guided. Both runs
contain integer counts for findings, accepted, falsePositives, duplicates
and costMicros in the same currency. Record adjudicated outcomes. The
command checks overlap and scope and reports paired totals. It does
not invoke a provider or establish that the reviewers were blinded.

## Review perspectives

Solo reviews prioritize up to eight files per signal for access checks and
removed behavior. Every selected file stays in scope. Multiple files or
caller hints trigger a check for mismatched contracts. The reviewer also
checks runtime behavior, resource use and boundary cases.

Councils divide six perspectives across two or three independent reviewers.
Team workers split them across the existing assignments. The final reviewer
revisits overlooked hunks before answering. This sweep uses the same call.
Independent [verification](quality.md) remains separately configurable.
Existing routing controls determine review depth. No extra provider calls
or permissions are required, though longer instructions can cost more tokens.

Use the [review evaluation](quality.md) to compare one perspective at a time
against the evidence rubric. Check false positives, missed causes, latency and
cost before promoting a change. Keep provider output private.
