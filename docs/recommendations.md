# Repository recommendations

Use the public [CLI](review.md#build-once) with Node 24 and a trusted local Git checkout. Run from the repository being assessed. Scans read committed objects, ignore symlinks and never run the project's scripts. Keep policy and SQLite history under operator control outside untrusted checkouts. Use a separate private directory per installation.

## Compare two commits

Try this in the HexyBot checkout after building.

```sh
head=$(git rev-parse HEAD)
base=$(git rev-parse HEAD^)
node dist/cli.js recommend scan examples/recommend.json "$head" "$base"
```

Omit the base for a single snapshot. Add `--json` for automation. Use a policy from the trusted base for both revisions. The Markdown can go in a private PR job summary. The comparison includes deterministic [JS and TS findings](quality.md) on added lines. Recommendations explain the evidence, impact, effort, confidence, fix and verification. Observations describe patterns. Gaps identify unavailable checks. No model or GitHub access is required.

The score averages equally weighted binary checks with known results. Deltas require identical categories. A perfect score only covers the checks shown. The built-ins check nonempty root instructions and README, inline backticked `npm run NAME` examples against root scripts, test or check script presence, Node lockfile presence, GitHub workflow presence and explicit workflow or job `write-all`. They cannot verify build success, effective permissions or external CI. Review workspace-specific advice manually. Git reads stop on errors, a tree listing over 2 MB, more than 100 content reads or over 2 MB of selected content.

## Keep a weekly briefing

Copy the [sample](../examples/recommend.json) and set the actual GitHub name and numeric ID. Optional rules require a companion file whenever a directory contains regular files. Set `confidence` to `high` to hide medium-confidence advice. Filtering leaves scores unchanged.

```json
{
  "repo": "demo/app",
  "repoId": 7,
  "confidence": "medium",
  "rules": [{ "scope": "src/cart/", "require": "test/cart.ts" }]
}
```

Use a trusted scheduler to record the current default branch daily and run the last command each Monday. Keep one persistent database. Only record revisions in order. Use scan for PRs and historical comparisons.

```sh
umask 077
node dist/cli.js recommend record policy.json history.sqlite "$(git rev-parse origin/main)"
node dist/cli.js recommend weekly policy.json history.sqlite
```

For example, on a trusted host with Node 24 on the cron PATH, install these entries after adjusting paths and branch. The first job refreshes the remote tracking branch and the second writes a private Markdown digest. Check the displayed revision if a scheduled fetch fails.

```text
15 5 * * * umask 077 && cd /srv/project && git fetch origin main && node /srv/hexybot/dist/cli.js recommend record /srv/private/policy.json /srv/private/history.sqlite "$(git rev-parse origin/main)" >/dev/null
30 5 * * 1 umask 077 && cd /srv/project && node /srv/hexybot/dist/cli.js recommend weekly /srv/private/policy.json /srv/private/history.sqlite >/srv/private/weekly.md
```

The report prioritises high impact, shows new, outstanding and regressed items and lists fixes verified in the past seven days. It warns when the last scan is a week old. A missing check cannot resolve an item. Use the ID in the report to manage reminders.

```sh
node dist/cli.js recommend snooze policy.json history.sqlite commands
node dist/cli.js recommend dismiss policy.json history.sqlite commands
node dist/cli.js recommend restore policy.json history.sqlite commands
```

Snoozes expire after seven days. Dismissals last until restored or verified fixed. Regressions return to the briefing.

## Learn from reviewed outcomes

Import operator-confirmed observations with `node dist/cli.js recommend observe policy.json history.sqlite events.json` before recording. Use stable positive report IDs and short public-safe topic slugs. Group only equivalent outcomes. Keep raw traces, prompts and logs private.

```json
{
  "repoId": 7,
  "events": [
    { "kind": "review", "topic": "format", "id": 8 },
    { "kind": "review", "topic": "format", "id": 9 },
    { "kind": "review", "topic": "format", "id": 10 },
    { "kind": "bug", "topic": "large-text-checkout", "id": 11 }
  ]
}
```

Three distinct reports for one topic propose a review rule (`review`), setup guide change (`setup`), local check (`ci`), reproduction guide (`triage`) or reusable recipe (`repair`). One confirmed `bug` proposes a regression test. For example, replay the [large-text journey](simulator-qa.md) with its control and record the evidence ID. Review each proposal before adopting it. The CLI keeps up to 500 observations across 30 groups for 30 days from import. Expiry removes the suggestion without claiming a fix. For stateless scans, put the events array in the policy.

To include a [maintenance report](maintenance.md), add its `evidence` array and `incomplete` flag under `maintenance` in the policy with the same numeric `repoId` and `task` (`ci`, `dependencies`, `security` or `upstream-scan`). Only the count and task appear. A partial empty report cannot close a follow-up.

## Approve one issue

Review the latest record and its intended audience first. A repository may have public issue intake enabled. Give the CLI a repository-scoped `GH_TOKEN` with contents read and issues write only for this command. Replace the SHA and ID with the exact reviewed values.

```sh
node dist/cli.js recommend issue policy.json history.sqlite HEAD_SHA commands --write
```

This publishes the evidence, suggested change, verification and revision, which may include paths, topic names and IDs. The CLI checks repository identity, default branch tip and current visible advice, reserves the item locally before posting and reads the issue back. GitHub cannot atomically bind issue creation to a branch tip. If a request fails, check GitHub before any manual recovery. A reservation blocks retries for that unresolved item in this database, including after an uncertain response. Keep the database backed up.

Use [gateway approval](gateway.md) on the issue. Request `@hexybot triage`, inspect scope and verification, then use `@hexybot approve REF` for an accepted change in a write-enabled installation. The recommendation grants no draft or merge authority. Stop scheduled runs and remove the token to disable the integration. Existing issues remain on GitHub.
