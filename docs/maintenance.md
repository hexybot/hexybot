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
