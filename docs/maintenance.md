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
