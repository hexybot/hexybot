# Let GitHub coordinate competing work

Start with GitHub Actions. GitHub holds the issue, assignments, branch heads,
PR links, approvals and follow-up comment. Each repository controls its own
policy, credentials and schedule. There is no shared HexyBot hosting account.
For the separate local queue and operator panel see the [Node App](gateway.md).
External tracker automation uses the [tracker worker](sources.md#coordinate-tracker-drafts).

## Run with GitHub alone

1. Configure [drafts in GitHub Actions](drafts.md#run-a-draft-entirely-on-github-actions)
   or [issue intake](../examples/issue-intake.yml). Create the issue labels
   `hexybot:watch` and `hexybot:stop`. Approved GitHub issue jobs need
   Issues write to apply a hold and Contents and Pull requests read to inspect
   work. Preview stays read-only. Keep the existing publishing permissions.
2. Copy [hexybot-watch.yml](../examples/hexybot-watch.yml) to
   `.github/workflows/hexybot-watch.yml` on the protected default branch.
   Verify the pinned source is available in the checkout repository. Set
   `HEXYBOT_REPOSITORIES` to a JSON array of numeric owner/repository ID pairs
   such as `["123/701"]`, configure `HEXYBOT_DRAFT_POLICY` with the enabled
   repository and exact paths, and set `HEXYBOT_WATCH=true`. The workflows in
   HexyBot itself also require `HEXYBOT_GITHUB_ISSUES=true`.
3. Test on a disposable issue. Assign it, request a draft and confirm that
   HexyBot adds the watch label and creates no branch. Run the follow-up
   workflow manually, unassign the issue and check that the same comment
   changes. The workflow also runs hourly and on unassignment and PR closure.
   On unassignment it reads the issue directly so a stale label list cannot
   hide the handoff. It uses only the workflow token. Keep the checkout pinned and never run
   PR code or interpolate event text in the privileged follow-up job.

## How to hand work back

Assign the ticket or add `hexybot:watch` as soon as someone takes it.
GitHub issue drafts also look for open closing PR links, same-repository
ticket PRs, unexpected edits on the draft branch and overlapping changes on
branches such as `fix/issue-42-login`. Use an explicit assignment or link
when branch names omit the issue number. Unpushed edits, inaccessible private
work and unrelated branch names can be invisible. A ticket author alone
does not establish ownership.

The Node App gives automatic drafts 15 minutes for corrections and requeues
holds every 15 minutes without spending a retry. Actions checks at execution
time. It ends a held run, freeing the runner. Both check again during long
model calls and before publication. A competing push can still race a final
API call. HexyBot does not undo a published commit or close someone else's PR.

The watcher updates one Actions bot comment per open watched issue. After
24 hours without a change in observed ownership or heads it asks for an
update. When activity disappears, verify the result. Close a completed issue
or have a configured owner remove the watch label and issue a fresh approval
for remaining work. A still-valid queued App request can resume on its next
check. Removing the label while work is active causes another hold. Add
`hexybot:stop` to suppress follow-up comments and block drafts. Cancel queued
App work separately for a permanent withdrawal.

The watcher never grants approval, removes a hold or runs a model. It handles
up to 100 open watched issues per run. Draft checks reject incomplete reads,
including more than 20 closing links or over 1,000 branches or open PRs.
Review failed runs and API limits before enabling this on a busy repository.

## Optional GitHub App relay

Use this only if you want one webhook endpoint for several installations.
One operator owns one GitHub App and can route many workspaces and repositories
through one deployment. Separate operators or trust boundaries should use
separate Apps and deployments. Anyone with the App private key can potentially
access all its installations. Keep this key out of workspace workflows.
Use separate credentials for draft publication.

Give the relay App Actions write for
[workflow dispatch](https://docs.github.com/en/rest/actions/workflows#create-a-workflow-dispatch-event)
and Issues and Pull requests read for webhook subscriptions. Install it on
selected repositories. Subscribe to Issues and Pull request events with
JSON delivery to `https://YOUR-HOST/github`. Use a random webhook secret
of at least 32 characters. Supply the numeric App ID, multiline private key,
webhook secret and a route list like this one. Use each repository's protected
default branch. Update routes after transfers, renames or reinstalls.

```json
[
  { "installation": 302, "repoId": 701, "repo": "octo-org/example", "ref": "main" },
  { "installation": 411, "repoId": 802, "repo": "other-org/project", "ref": "stable" }
]
```

The relay verifies the raw signature, limits deliveries to 1 MiB and matches
installation ID, repository ID and name. Only PR closure and issue unassignment
can wake the fixed watch workflow. The dispatch sends only the configured ref.
The relay requests a repository-scoped Actions token and attempts revocation
after dispatch. It stores no task data and needs no database, queue, volume
or model key. Disable payload logging at the proxy and host.

Keep the hourly schedule as a fallback for missed or failed deliveries.
Signed redeliveries can start additional runs. Workflow concurrency and
comment checks limit duplicate work. Once tested, set
`HEXYBOT_WATCH_RELAY=true` to skip native event jobs. Unset it to switch back.

### Cloudflare Workers

Use the [native Worker configuration](../deploy/wrangler.jsonc) in your own
Cloudflare account. From the repository root, log into Wrangler and enter each
value at its secret prompt. Paste the route list as compact JSON.

```sh
wrangler deploy --config deploy/wrangler.jsonc --dry-run
wrangler secret put HEXYBOT_APP_ID --config deploy/wrangler.jsonc
wrangler secret put HEXYBOT_PRIVATE_KEY --config deploy/wrangler.jsonc
wrangler secret put HEXYBOT_WEBHOOK_SECRET --config deploy/wrangler.jsonc
wrangler secret put HEXYBOT_ROUTES --config deploy/wrangler.jsonc
wrangler deploy --config deploy/wrangler.jsonc
```

### Docker

Inject the same four environment variables from your secret manager. Preserve
PEM newlines. Put a TLS reverse proxy in front of the loopback listener.

```sh
docker build -f deploy/Dockerfile -t hexybot-relay .
docker run --rm --read-only --cap-drop=ALL -p 127.0.0.1:8484:8484 \
  -e HEXYBOT_APP_ID -e HEXYBOT_PRIVATE_KEY -e HEXYBOT_WEBHOOK_SECRET \
  -e HEXYBOT_ROUTES hexybot-relay
```

For either host, check GitHub's delivery history. A signed ping returns 204,
a bad signature returns 401 and an accepted dispatch returns 202. An ignored
event or unlisted repository returns 204. Check routes, App grants and the
workflow ref on 502. Confirm a workflow run in the intended repository before
enabling relay mode.
