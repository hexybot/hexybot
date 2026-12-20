# Engineering recipes

Preview a maintenance report before granting access. These recipes use fixed rules and make no model calls. They never change repository contents, approve work, delete branches, close issues or publish releases. Chat delivery is a separate opt-in.

## Try a report offline

[Build the CLI](review.md#build-once) and run these commands from the HexyBot checkout.

```sh
node dist/cli.js recipes list
node dist/cli.js recipes try examples/recipes.json
node dist/cli.js recipes run examples/recipe-import.json examples/recipe-evidence.json
```

The sample shows a failing test step, a dependency PR and a draft changelog. The import groups two synthetic support tickets into one issue proposal. Keep real reports private.

Run `npm run setup` and select **Engineering recipes**. Try “show stale PRs and failing CI”. Local keyword matching suggests checkboxes. Use generic terms since the query appears in browser history. Enter the repository name and numeric ID, adjust the limits, preview synthetic results and download `recipes.json`. You can also edit the [example policy](../examples/recipes.json). Downloading a policy enables no jobs.

## Run with GitHub

Set `GH_TOKEN` in the host environment with read access to the selected data. Run `node dist/cli.js recipes run recipes.json --github`. The repository name and ID must match. Select only the reports you need.

- **ci** reads Actions runs and failed jobs, locates the first failed step and suggests a follow-up. It reads no logs. Coverage is limited to the most recent 100 runs since the start of the UTC day containing the lookback boundary and 100 jobs per failed attempt.
- **updates** groups open Dependabot and Renovate bot PRs by the `security` and `major` labels and other updates. Labels are hints. Keep version bumps and batching with your updater, as in the [weekly Dependabot configuration](../.github/dependabot.yml). Use the [private alert inbox](maintenance.md#secret-scanning-and-dependabot-inbox) for security alerts.
- **stale** lists idle PRs and issues with age and dependent PRs. Drafts and items with an excluded label are omitted. Edit `exclude` to replace the default labels. Set `staleDays` from 1 to 365, default 14.
- **branches** lists recently merged same-repository branches whose unprotected tip still matches the merged PR head. It excludes the default branch and open PR heads and bases. Partial input suppresses candidates. Recheck the live tip and branch rules before manual cleanup.
- **release** groups recent merges into the default branch by title and labels for a draft changelog. **weekly** counts those merges, open PRs and open issues. Set `days` from 1 to 90, default 7.
- **wip** reports draft PRs and title markers. Use the separate check below for commit messages.

The read budget `maxReads` defaults to 20 requests and allows 1 to 50, including the repository lookup. PR, branch and issue lists have a five-page limit per query. Each section shows at most 100 items. Check `incomplete` and `missing` before acting. CLI reports exit 3 for partial coverage and 1 for rejected input or a failed gate. A complete report can contain findings.

For either workflow, [enroll the exact owner and repository](review.md#repository-enrollment) in the Actions variable `HEXYBOT_REPOSITORIES`. Verify enrollment before requiring a check because GitHub can treat a skipped job as successful.

For a Monday report at 08:17 UTC, copy [recipes.yml](../examples/recipes.yml) to `.github/workflows/`. Set the repository variable `HEXYBOT_RECIPES` to your JSON policy with only the GitHub reports above. Try manual dispatch on the default branch. The job posts results to the Actions summary and fails on partial coverage. Anyone with access to that summary may see PR titles, job names and branch names. Remove unused read permissions when narrowing the selection.

## Check unfinished work

Install [wip.yml](../examples/wip.yml) independently. It checks the current PR, reads all commit messages and rechecks the title, draft status and head before passing. A draft or any `WIP`, `work in progress`, `do not merge`, `:construction:` or 🚧 marker holds the check. An earlier WIP commit still counts after a later fix. Unavailable data, a changed snapshot or more than 100 commits fails the check.

To enforce it, require **HexyBot work in progress** in your repository rules. Protect workflow changes and keep native draft protections. Title edits can race a merge before a replacement check starts. Neither example checks out PR code. To disable the check, remove its requirement before removing the workflow.

For a manual check, include `wip` and allow at least three reads. Run `node dist/cli.js recipes gate recipes.json PR_NUMBER HEAD_SHA --github` with the full PR head SHA.

## Check commits and imported evidence

For local review, create a policy with just `review` and `docs`. From the target checkout, pass absolute paths to the built CLI and policy and full commit IDs.

```sh
node "$HEXYBOT" recipes scan "$POLICY" "$(git rev-parse HEAD^)" "$(git rev-parse HEAD)"
```

**review** flags changed source files without a similarly named changed test. **docs** locates references to removed declaration names in committed README and docs Markdown, up to 50 files and 750 KB. Both are heuristics. Confirm coverage and symbol identity manually. The operator chooses the checkout and must verify its identity.

Use the [import policy](../examples/recipe-import.json) and [synthetic evidence](../examples/recipe-evidence.json) for three more reports. **flaky** requires different attempts with opposite outcomes for the same suite, test and commit. **errors** matches the exact deployed SHA and an overlapping path, which alone cannot establish causality. **support** groups numeric IDs by component and fingerprint into private proposals. Supply only sanitized identifiers and metadata. Omit raw messages, logs and customer details.

Use a trusted exporter for each repository and set `repoId` to match. Mark unavailable or truncated arrays in `partial` by name. Add `--github` to combine imported evidence with live reports. Local data cannot replace failed GitHub reads.

### Triage crashes and service incidents

The `errors` recipe accepts the same incident format from a trusted
exporter for any platform or provider. Use one export per enrolled repository.
For example, save this as a private evidence file:

```json
{
  "repoId": 7,
  "errors": [
    {
      "format": "incident-v1",
      "source": "testflight",
      "platform": "ios",
      "kind": "crash",
      "id": "crash-42",
      "build": "310"
    },
    {
      "format": "incident-v1",
      "source": "trigger-dev",
      "platform": "backend",
      "kind": "failed-run",
      "id": "run_7",
      "release": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      "paths": ["trigger/report.ts"]
    }
  ],
  "commits": [
    {
      "sha": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      "paths": ["trigger/report.ts"]
    }
  ]
}
```

Run `node dist/cli.js recipes run examples/recipe-import.json INCIDENTS.json`
using a policy with `errors` selected. The example import policy selects
other reports as well. Supply their arrays or remove those recipes from the
policy.

- Set `format` to `incident-v1` for cross-platform records. Use lowercase
  source and platform labels with letters, digits, dots and hyphens. Set `kind` to `crash`, `anr`, `error`, `log`, `failed-run`,
  `deployment` or `configuration-change`. Use a stable, non-sensitive
  incident ID and an optional build ID.
- Set `release` only after mapping the affected build, execution or
  deployment to a full Git SHA from trusted build metadata. Supply
  repository-relative `paths` after symbolication or source mapping.
  When the release is missing, the report asks you to map the affected
  build to a commit. Once the release is mapped, the report flags missing
  paths. An exact SHA and path overlap suggest where to investigate.
- Existing numeric incident records with `release` and `paths` still work.
  Mark truncated or unavailable sources in `partial`. Keep raw payloads,
  stack traces, breadcrumbs, logs, tester details and customer data in
  the original system. The report shows identifiers and correlation status.
- Use [the incident source guide](integrations.md#incident-evidence) to
  qualify the exporter and choose a verifier. This recipe reads an export
  and produces a report. Provider polling and draft approval are separate.

## Keep history and deliver status

Use a private directory outside the checkout and a separate SQLite database per installation. To try history locally, run the following in the HexyBot checkout.

```sh
history_dir="$(mktemp -d)"
node dist/cli.js recipes record examples/recipe-import.json "$history_dir/runs.sqlite" examples/recipe-evidence.json
node dist/cli.js recipes history examples/recipe-import.json "$history_dir/runs.sqlite"
```

For live reports, use `recipes record recipes.json HISTORY.sqlite --github`. The journal keeps the latest 100 records per configuration with timestamps, counts, fingerprints, coverage and weekly totals. A policy change starts a separate history. Remove the private database when retiring the installation.

Set `HEXYBOT_RECIPE_TOKEN` only on the delivery host. Set `HEXYBOT_RECIPE_CHAT` independently of the report policy, for example with this synthetic Slack configuration.

```json
{ "repoId": 7, "provider": "slack", "channel": "C12345", "users": ["U12345"] }
```

For Discord, use `discord` and string channel and user IDs of 17 to 20 digits. For Mattermost, use `mattermost`, add `"origin": "https://chat.example.org"`, and supply Mattermost channel and user IDs with a bot bearer token in `HEXYBOT_RECIPE_TOKEN`. Restrict channel membership because everyone there can see the replies. Grant the bot channel posting access and, for polling, history and message content access. Use a host scheduler for these one-shot commands.

- `recipes chat recipes.json HISTORY.sqlite` reads up to 15 recent messages and answers up to three allowlisted requests from the past ten minutes. Send `!hexybot status` or a selected recipe such as `!hexybot ci`. Replies contain counts and coverage only. Chat grants no approval rights.
- `recipes notify recipes.json HISTORY.sqlite` defaults to `notify` set to `off`. Choose `digest` for one summary per UTC day or `attention` for distinct sets of findings or incomplete reports each day. Complete weekly and release sections alone do not trigger attention alerts.

Both commands require a record less than 24 hours old. Delivery reserves a receipt before posting. A lost response can mean a missed message. Stop the scheduler and remove the token to disable delivery.
