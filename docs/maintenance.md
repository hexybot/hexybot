# Read-only maintenance inspection

The maintenance REST adapter supports `ci`, `dependencies`, `security` and `upstream-scan`. It reports metadata and never downloads workflow logs, follows response links, executes repository content or changes GitHub state. Pagination and row caps are reported as incomplete. Security output includes dependency and advisory metadata only.

Config is trusted local JSON containing `repo` as `owner/name`; upstream scans also require `upstream` as `owner/name` and require a starting `base` ref and accept a `head` ref (default `main`). Use a token with only the read permissions needed for the selected endpoint.

Examples after building (`npm run build`):

```sh
GH_TOKEN="$GH_TOKEN" node dist/cli.js inspect ci ./maintenance.json
GH_TOKEN="$GH_TOKEN" node dist/cli.js inspect dependencies ./maintenance.json
GH_TOKEN="$GH_TOKEN" node dist/cli.js inspect security ./maintenance.json
GH_TOKEN="$GH_TOKEN" node dist/cli.js inspect upstream-scan ./maintenance.json
```

Example `maintenance.json`:

```json
{ "repo": "acme/widget", "upstream": "upstream/widget", "base": "v1.0", "head": "main" }
```

Treat the output as potentially private. CI reports unsuccessful runs on the first page. Dependencies checks up to ten individual PRs if list results omit merge status. Unknown states and pagination produce partial reports. Upstream scans compare two refs in the upstream repository, so the downstream fork can have unrelated history.

Use the [App commands](gateway.md#ask-about-an-issue) to attach a report or a pinned upstream patch to an issue. The CLI itself makes no edits. Keep security alert reports private.

## Code scanning without Copilot Autofix

Install the [scan workflow](../examples/scan.yml) to read GitHub code scanning
results after CodeQL completes or on manual dispatch. Add third-party workflow
names to the trigger when needed. The public summary shows coverage and a link
to GitHub's access-controlled report. The workflow never posts alert text,
uploads findings, calls a model, dismisses alerts or requests secret scanning
data. It uses only contents and security events read permissions.

For private triage, run `node dist/cli.js inspect code-scanning scan.json` with
`GH_TOKEN` and a JSON file containing `repo`, `branch` and the expected full
commit `sha`. The CLI sorts open alert numbers by severity, omits source and
descriptions, and reports missing, stale, inaccessible or partial coverage.
Coverage checks the newest analysis per tool and category in the last 100
analyses. A capped history cannot establish coverage for older tools.

The default `HEXYBOT_SCAN_THRESHOLD=report` makes no merge decision. Use
`critical`, `high`, `medium` or `low` to fail this reporting job for that
security severity or higher or for incomplete coverage. Quality-only results
are still listed by the CLI. The default-branch report is not a PR gate.
Keep GitHub's native scanning checks and protection rules for merge controls.

### Secret scanning and Dependabot inbox

Run `node dist/cli.js inspect security-inbox maintenance.json` in a private
terminal with a read-only `GH_TOKEN` scoped to secret scanning and Dependabot
alerts. GitHub receives `hide_secret=true` on every secret alert request.
Only alert numbers, priorities and fixed actions leave the adapter. Unknown
and active credentials need prompt investigation and rotation by their owner.
Verify that inactive credentials really were revoked. Never paste alerts or
credential values into issues, prompts, logs or chat. The adapter does not
open location URLs, test credentials, change settings or dismiss alerts.

Check each product's coverage separately. Disabled products and denied reads
return unavailable. The limit is 250 alerts per product.
Extra pages or missing or repeated cursors yield partial coverage. The built-in Actions token does not grant
all of these reads. Use the separate optional inbox workflow with an isolated
read-only credential and keep GitHub's native private notifications enabled.

## Track a public downstream project (pilot)

Use the [upstream Action](../upstream/action.yml) for a public project that
intentionally keeps local changes to another public codebase. It works with
or without common Git ancestry when the downstream starts from a known
snapshot. It cannot infer the correct baseline for a rewritten application.
Start with the read-only scan for a project that needs selective ports.

### Enroll one repository

1. Use `gh api repos/OWNER/REPO --jq '[.owner.id,.id,.full_name,.default_branch]'`
   for both repositories. Review licensing, attribution and the actual starting
   commit. Protect changes to workflow files, the policy and compatibility tests.
2. Add `.hexybot/upstream.json` to the downstream default branch. Use the
   destination owner and repository IDs and the exact public source identity.
   Pick a simple source branch and a dedicated top-level directory absent from
   upstream. The example tracks a development branch without releases.

```json
{
  "ownerId": 11,
  "repositoryId": 22,
  "source": "sample/editor",
  "sourceId": 33,
  "branch": "develop",
  "directory": "overlay",
  "stable": false
}
```

1. Put the last **adopted** upstream commit (40 lowercase hex digits) in
   `overlay/upstream.sha`. Keep local adapters and contract tests in that
   directory. For the first import, move inherited workflows from
   `.github/workflows` to `.github/upstream-workflows`. Leave only trusted
   downstream jobs in the active directory. Review other automation and
   deploy hooks before enabling branch pushes.
2. Optionally set `stable` to true. Start `overlay/stable.txt` with a verified
   stable release, one line containing `v1.2.3 FULL_COMMIT_SHA NUMERIC_RELEASE_ID`
   separated by single spaces. Check the peeled tag commit with
   `git ls-remote --tags` and the release ID with
   `gh api repos/OWNER/REPO/releases/tags/v1.2.3 --jq .id`. This tracks
   published v-prefixed three-part versions separately from branch updates.
   It records source references only. Never infer deployment from discovery.
3. Copy this caller to `.github/workflows/hexybot-upstream.yml`. Replace
   `REVIEWED_COMMIT` with the full SHA of a reviewed HexyBot commit containing
   the Action. Use a fresh GitHub-hosted Ubuntu runner with no project secrets.
   The Action checks out the downstream and uses Node 24, Git and GitHub CLI.

```yaml
name: HexyBot upstream
on:
  workflow_dispatch:
  schedule:
    - cron: "17 22 * * *"
permissions:
  contents: read
concurrency: hexybot-upstream
jobs:
  track:
    runs-on: ubuntu-latest
    timeout-minutes: 15
    steps:
      - uses: hexybot/hexybot/upstream@REVIEWED_COMMIT
        id: upstream
        with:
          prepare: "false"
```

Dispatch from the default branch and verify the source, destination and pins
in the summary. Other refs and mismatched IDs fail. The `upstream-scan`
report can be partial. Check the full comparison before adoption.

### Opt into one rolling review branch

First try `prepare: "true"` with read-only permissions. This builds a local
Git commit using three-way merge without checking out incoming files.
A write requires a separate, downstream-controlled publisher. To opt in,
set `contents: write` and append this step to the same job after review.

```yaml
- name: Publish the prepared review commit
  if: steps.upstream.outputs.commit != ''
  env:
    GH_TOKEN: ${{ github.token }}
    COMMIT: ${{ steps.upstream.outputs.commit }}
  run: |
    gh auth setup-git
    git push origin "$COMMIT:refs/heads/hexybot/upstream"
```

The publisher never force-pushes. After pushing the branch, optionally run
`node "$UPSTREAM_SCRIPT" publish-pr` (using `UPSTREAM_SCRIPT: ${{ steps.upstream.outputs.script-path }}`
with `PR_TOKEN` or `GH_TOKEN`, `PR_BASE`, `PR_HEAD`, and optional
`PR_FALLBACK=summary` for organizations that block Actions PR creation) to
create or update one rolling review PR per branch (`hexybot/upstream` and, when
`stableBranch` is configured with `prepare-stable: "true"`, the separate
stable branch). Open one PR into the downstream default branch, run the actual
service checks and use a merge commit. Delete the merged review branch. A scan
or an unmerged candidate does not advance the adopted pin. The Action does not
run incoming scripts, call a model, publish releases or deploy. When
preparation stops on a conflict, protected path, license/submodule change or
missing history, it emits `status` (`conflict` or `blocked`) and a JSON
`handoff` output matching `parseUpstreamHandoff` in
`src/tasks/upstream-port.ts`. Git failures report sanitized stderr (tokens and
control characters stripped).

The Action paginates up to 500 releases (`per_page=100`, up to 5 pages) and
accepts configurable fetch depths via `upstreamDepth`/`downstreamDepth` policy
fields or `upstream-depth`/`downstream-depth` inputs (defaults `512` and `64`,
capped at `10000`). For selective ports and duplicate prevention, use
`src/tasks/upstream-scan.ts`, `src/tasks/upstream-port.ts` and
`src/tasks/upstream-ledger.ts` (`discovered` -> `proposed` -> `verified` ->
`merged` -> `released` -> `deployed`, plus `skipped`/`blocked`/`failed`).

Run `node --test test/upstream-tracking.test.ts test/upstream-port.test.ts` in
HexyBot to exercise the offline fixtures.
