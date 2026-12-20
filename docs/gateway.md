# Run the HexyBot GitHub App

For GitHub issue drafts and follow-ups, start with [GitHub Actions](self-hosting.md).
The optional Cloudflare or Docker relay serves multiple installations. The
stateful Node service can [host several repositories](#host-multiple-repositories-in-one-container) in one container.

Use the [review Action](review.md) for PR reviews alone. Add this optional Node 24 service when you want issue conversations, durable decisions or draft pull requests. Each repository has a separate policy and queue. Run it on a trusted host with a local disk. No Kubernetes cluster or hosted HexyBot account is required.

This is an experimental implementation tested against synthetic webhooks, GitHub responses and verifier commands. Start with a disposable repository and triage only. The live installation and Docker pilot remain opt-in.

See [provider setup](providers.md) for ordered credentials, Codex device login, ACP agents and task-specific models.

## Guided setup

From a trusted checkout with [frozen dependencies](review.md#build-once) on macOS or Linux, run `npm run setup`. Optionally append `-- OWNER/REPO` to prefill IDs and check review setup using your authenticated GitHub CLI. This reads the named repository, current user and Actions configuration from github.com. If lookup fails, enter the IDs manually. The setup server listens on loopback. Open the printed URL as `operator` and read the password from the printed file.

- **On this computer** shows the offline review commands and links to local model sign-in and tests. Local logins persist. Temporary proxy settings and the panel password expire when the server closes.
- **GitHub Actions** generates enrollment variables, settings links and a review checklist. Use a built CLI and inspect the workflow before installing it. The wizard does not push or activate workflows. The setup inspection compares the direct review actions, optional triage and explicit HexyBot source checkouts in the standard workflow. A matching pin still requires an installed-workflow test.
- **Simulator and release pipelines** inventories existing jobs and prepares workflow files for a setup PR. [Bootstrap guide](pipeline-bootstrap.md)
- **App gateway** creates a disabled, triage-only policy with Command Code or OpenAI, a daily call limit and optional hours. Download it to private storage. Keep credentials on the host. The next section explains activation and the [dashboard login](#github-sign-in-for-repository-administrators).

The wizard stops after 30 minutes or Ctrl+C. It only asks for non-secret settings. These can appear in local browser history. The server removes its temporary password on normal exit. Downloaded files remain.

## Self-hosted console

Open `/operator` on your dashboard host. If the reverse proxy also forwards
`/`, that address offers the same [GitHub sign-in](#github-sign-in-for-repository-administrators)
and returns an active session to the console. A password-only gateway on
loopback opens the browser’s password prompt from **Open console**.
No hosted account or asset server is needed.

On a shared host, search **Repositories** by name. Check the queue status,
today’s call count and waiting decisions before choosing a repository.
On a phone, use **Menu** to switch views. The console follows the system
color scheme. Without JavaScript the dashboard sections remain on one page
and browser search works in place of the interactive filters.

| View          | What to check                                                                                                                                                                                                   |
| ------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Overview      | Follow the checklist on an empty queue. Select a recent job to expand its stages and handoff. Refresh to get current data and fresh forms. Read-only dashboards refresh every 30 seconds.                       |
| Owner inbox   | Open the original issue to respond as a policy owner. GitHub admin access alone grants no approval rights.                                                                                                      |
| Jobs          | Filter the latest 50 jobs by status or search by task, issue number or job ID. Expand a job for its attempt, failure or handoff. [Queue controls](#operator-controls-and-estimates) require administrator mode. |
| Usage         | Compare seven UTC days of model reservations and reported token costs. Check provider capacity, daily write attempts and hourly tracking reads.                                                                 |
| Configuration | Check intake, limits, routing hours and fallbacks. Change the trusted policy on the host and restart the gateway.                                                                                               |

Administrators can manage models, [provider proxies](providers.md#per-provider-proxies)
and configured knowledge sources. GitHub sessions also support Actions
checks and optional [GitHub Actions secrets](#save-to-github-actions).
A configured model route does not establish provider access. **Test connection**
uses one synthetic call on a supported login or agent.

## Find incomplete installations

Run `npm run setup -- --org ORG` or enter an organization in **Check GitHub setup**. Each page scans up to ten GitHub repositories, displaying only those where GitHub confirms admin access. It checks the standard review workflow and enrollment before suggesting the next step. Choose **Check Actions** for a detailed report or **Set up gateway** to prefill a starter policy. An Actions workflow is optional for gateway-only repositories.

On a shared gateway, **Find unconfigured repositories** compares GitHub App access with loaded policy IDs. It lists active repositories you administer within installations where you can access a configured shared dashboard. Repositories assigned to other hosts or excluded from the shared dashboard stay hidden. Discovery never enrolls a repository. The host operator must approve and install the policy.

For a single repository, use **Check GitHub Actions setup** under Configuration with GitHub admin sign-in, or enter `OWNER/REPO` locally. These read-only checks cover the standard human PR review path.

- Check for an active workflow at the standard path or with the standard name, the numeric enrollment pair, repository overrides of organization variables and an explicitly disabled review mode.
- Inspect the three review environments, default-branch rules and expected credential names. A broader model key does not provide the same isolation as an environment secret.
- Follow the settings links to fix issues and recheck. The report never displays variable values or reads secret contents. It does not verify custom workflow logic, the pinned revision, model access or the organization policy grant. Complete a [test review](review.md#install-in-a-github-repository) before rollout.

**Unverified** means a check could not confirm its result. GitHub App access to Actions, variables, environments and secret metadata can be limited. Lists check up to 100 entries and incomplete results cannot establish absence. Use an authorized local GitHub CLI session if you prefer to keep App permissions narrow.

## Connect a repository

1. [Register a GitHub App](https://docs.github.com/en/apps/creating-github-apps/registering-a-github-app/registering-a-github-app) for your account or organization. Install it on the selected repository. Grant metadata read, contents read and issues write. Subscribe to issues and issue comments. Installation removal and suspension stop the queue. The App name can differ from the literal command prefix `@hexybot`.
2. Copy [the disabled example](../examples/installation.json) outside the checkout. Set the exact `repo`, numeric repository ID, installation ID and numeric owner user IDs. The installation ID appears in the installation settings URL. GitHub's repository and user API responses include `id`. Keep the policy, database and exports in a private directory on an encrypted volume. Assign each repository its own credentials and state.
3. Inject `HEXYBOT_APP_ID`, `HEXYBOT_PRIVATE_KEY` (multiline RSA PEM), `HEXYBOT_WEBHOOK_SECRET` and `HEXYBOT_STATE_SECRET` from your secret manager. Generate two independent random secrets of at least 32 characters. Set the first as the App webhook secret. Keep the second stable across restarts. Set `CMD_API_KEY` for Command Code or configure `"provider": "openai"` with `OPENAI_API_KEY`. An optional `model` overrides the provider default. Never use secrets from an issue or a PR checkout.
4. From a [trusted build](review.md#build-once), check the effective policy. Set `enabled` to true when ready and run the gateway. Point an HTTPS reverse proxy at `127.0.0.1:8484/github`. Configure the public URL as the App webhook. Preserve the exact request bytes and GitHub headers, limit traffic and reject bodies over 1 MiB. Set `HEXYBOT_PORT` to change the listener.

```sh
node dist/cli.js admin config /srv/hexy/policy.json /srv/hexy/tasks.sqlite
node dist/cli.js gateway /srv/hexy/policy.json /srv/hexy/tasks.sqlite
```

The gateway checks the [webhook signature](https://docs.github.com/en/webhooks/using-webhooks/validating-webhook-deliveries) before parsing. It responds with HTTP 202 for accepted deliveries, including tracking hints and notices. Signed events with no handler get HTTP 204 without starting a worker. Inspect `admin status` for the outcome. A successful delivery alone does not establish that the job ran. A policy revision change stops processing. Restart after reviewing changes. Jobs and signed decisions remain tied to their original policy.

For an installation token access error, **Recent work** in `/operator` and
`admin status` show the requested permission levels and what to check.
Confirm that the App installation is active and includes the repository. An
account owner must [approve pending App permission changes](https://docs.github.com/en/apps/creating-github-apps/registering-a-github-app/choosing-permissions-for-a-github-app#updating-an-apps-permissions)
before the installation can use them. After correcting access, use **retry**
on the failed job if it has attempts remaining. Configured `failed` notifications
can still deliver through Slack, a webhook or It's a Plan when issue comments
are unavailable.

## Check App access and webhook subscriptions

On the trusted host, set `HEXYBOT_APP_ID` and `HEXYBOT_PRIVATE_KEY` and run
this read-only check with the same repository policy as the gateway.

```sh
node dist/cli.js inspect app /srv/hexy/policy.json
```

The command reads the [App registration and repository installation](https://docs.github.com/en/rest/apps/apps)
and [webhook configuration](https://docs.github.com/en/rest/apps/webhooks).
It checks the App and installation IDs, reports suspension, compares requested
permissions with actual grants, and checks for HTTPS, JSON and TLS verification.
The repository installation lookup uses the repository name. The App endpoints
do not verify the numeric repository ID, which the report marks as unchecked
with `repositoryIdVerified: false`. Confirm the ID against the repository on
GitHub. The report omits the hook URL and credentials. Review `requestedBeyondGrant`
with the installation owner. Confirm repository selection and approve only
the intended changes. Compare `events` with `installationEvents`. An empty
installation list alone cannot establish whether deliveries work. Check recent
deliveries in GitHub and verify a synthetic issue in a disposable repository.

`missingGatewayPermissions` covers the basic issue workflow and, outside
triage mode, draft publication. `missingEvents` compares the registration
with all 20 supported subscriptions. `eventsMissingReadAccess` identifies
subscriptions missing their repository read grant. Select only the features
you need. The [GitHub webhook reference](https://docs.github.com/en/webhooks/webhook-events-and-payloads)
describes each event and its actions.

| Subscribe to                                                                               | Minimum access for delivery          | Gateway behavior                                                           |
| ------------------------------------------------------------------------------------------ | ------------------------------------ | -------------------------------------------------------------------------- |
| Issues, Issue comment                                                                      | Issues read                          | Run configured intake and owner commands. Replies need Issues write.       |
| Issue dependencies, Issue relates to, Sub issues                                           | Issues read                          | Refresh existing plans for the affected root or ticket.                    |
| Pull request, Pull request review, Pull request review comment, Pull request review thread | Pull requests read                   | Refresh matching tracked PRs.                                              |
| Check run, Check suite                                                                     | Checks read                          | Refresh the matching commit.                                               |
| Status                                                                                     | Commit statuses read                 | Refresh the matching commit.                                               |
| Push                                                                                       | Contents read                        | Recheck tracked branches and revisions.                                    |
| Workflow run, Workflow job                                                                 | Actions read                         | Recheck the matching PR head. No dispatch, retry or log download.          |
| Code scanning alert, Dependabot alert                                                      | Read on the corresponding alert type | Record private notices for operator review.                                |
| Repository                                                                                 | Metadata read                        | Pause on archive, deletion, rename, transfer or visibility change.         |
| Installation target                                                                        | App event                            | Pause queues in the renamed installation.                                  |
| Meta                                                                                       | App-level Meta read                  | Warn on App hook deletion. Unscoped messages never pause unrelated queues. |

GitHub also delivers installation and repository access changes automatically.
Suspension, uninstall and repository removal pause affected queues. A lifecycle
pause records a notice and revokes running leases in the same transaction. A
request already sent can still complete. Check for partial GitHub effects and
verify policy IDs, repository name, visibility and grants before resuming the
queue or retrying a failed job. Reinstatement and permission acceptance never
resume work automatically.

`admin status` and the administrator dashboard show up to 20 recent notices per
repository. A delivery replaces an earlier notice for the same subject. When
GitHub supplies an alert update timestamp, older updates cannot replace the
latest timestamped notice. The queue retains the event, action, alert number
if present, receipt time and alert update timestamp if supplied. Confirm
current state on GitHub before acting. No alert text,
source or credentials go to a model. Private fixes still require the separate
rules and credentials described below.

Relationship and CI events schedule reads under existing budgets. They cannot
change the approved dependency graph, approve a draft or grant access to another
repository. Use the linked plan to define blocking steps explicitly. Drafts
need Contents and Pull requests write. Workflow dispatch needs Actions write.
No additional organization grants, workflow-file edits or check writes are
needed for webhook tracking.

Both Node listeners authenticate the body before routing. Signed JSON objects
for other GitHub events, future event names and unsupported actions get HTTP
204, even without installation or repository data. Valid deliveries without a
current matching tenant also get HTTP 204. The native intake Worker
and relay keep their smaller trigger sets and ignore the rest. Keep the
signature, 1 MiB limit and tenant checks enabled. Invalid deliveries may
return a 4xx response. The event header alone never authorizes work.

## One gateway container

For one repository, a single Node container runs the App webhook, durable
queue, job processing, operator dashboard and model sign-in. You can omit
the relay. The Cloudflare Worker in [self-hosting](self-hosting.md) handles
relay traffic only. It cannot run this SQLite and subprocess service.
Use a private data volume and an HTTPS dashboard origin. The base image
supports triage. Draft verification still needs a separate isolated Docker
environment. Keep the host Docker socket out of the gateway. Native agent
profiles require installing and pinning their clients separately.

Build from a trusted checkout. Make the policy readable by container UID
1000. Inject the secrets above at runtime. For a multiline App key, pass
the exported variable directly. Keep the policy mount read-only and keep
the data volume private across upgrades.

```sh
docker build -f deploy/gateway.Dockerfile -t hexybot-gateway .
docker run --name hexybot --restart unless-stopped \
  -p 127.0.0.1:8484:8484 \
  -v /srv/hexy/policy.json:/config/installation.json:ro \
  -v hexybot-data:/data \
  -e HEXYBOT_APP_ID -e HEXYBOT_PRIVATE_KEY -e HEXYBOT_STATE_SECRET \
  -e HEXYBOT_WEBHOOK_SECRET -e HEXYBOT_CODEX_SECRET -e CMD_API_KEY \
  -e HEXYBOT_GITHUB_CLIENT_ID -e HEXYBOT_GITHUB_CLIENT_SECRET \
  -e HEXYBOT_DASHBOARD_ORIGIN -e HEXYBOT_DASHBOARD_ADMIN \
  hexybot-gateway
```

## Run one gateway service

The gateway image serves browser sign-in, repository administration, GitHub
webhooks and queue execution on one listener. The root page opens GitHub
sign-in on the configured dashboard host. Use `GET /healthz` as a process
liveness check. It exposes no repository or database details and does not
probe GitHub, model providers or the sandbox.

HexyBot Cloud can package the gateway in the same image as its private
admission module. The module supplies an operator-controlled installation and
repository grant to the shared gateway. Self-hosting uses repository policy
and GitHub authorization without a paid entitlement.

## Host multiple repositories in one container

Use one trusted GitHub App, one webhook URL ending in `/github`, one port
and a persistent volume. Put one complete [policy](../examples/installation.json)
per repository in a read-only directory. For example, use `alpha.json` and
`beta.json`. Names start with a lowercase letter and contain up to 31 lowercase
letters or digits. There is no fixed repository count limit. Duplicate repository
IDs, names and dedicated dashboard hosts fail startup. Self-hosted gateways accept one GitHub owner and installation per process.
Split existing multi-owner configurations into separate processes and data directories before upgrading.

Pass the App ID, private key, webhook secret, GitHub client ID and client secret
as in the single-repository example. For each policy, prefix its other environment
variables with `HEXYBOT_REPO_`, the uppercase filename stem and two underscores.
For example, set these names in the secret manager for `alpha.json`, then repeat
with `BETA` and separate values for `beta.json`.

| Setting                                         | Purpose                                                       |
| ----------------------------------------------- | ------------------------------------------------------------- |
| `HEXYBOT_REPO_ALPHA__HEXYBOT_STATE_SECRET`      | Dedicated queue signing secret                                |
| `HEXYBOT_REPO_ALPHA__HEXYBOT_CODEX_SECRET`      | Dedicated subscription encryption secret                      |
| `HEXYBOT_REPO_ALPHA__CMD_API_KEY`               | Command Code key if selected                                  |
| `HEXYBOT_REPO_ALPHA__HEXYBOT_DASHBOARD_ENABLED` | Set to `false` to exclude this repo from the shared dashboard |
| `HEXYBOT_REPO_ALPHA__HEXYBOT_DASHBOARD_ADMIN`   | Set to `true` to enable controls                              |

Build the image as above. Inject the settings at runtime. The example assumes
a private environment file for the shared and prefixed settings, with the
multiline private key supplied separately.

```sh
docker run --name hexybot --restart unless-stopped \
  -p 127.0.0.1:8484:8484 \
  -v /srv/hexy/policies:/config:ro -v hexybot-data:/data \
  --env-file /srv/hexy/gateway.env -e HEXYBOT_PRIVATE_KEY \
  hexybot-gateway gateway /config /data
```

Outside Docker run `node dist/cli.js gateway /srv/hexy/policies /srv/hexy/data`.
Set **one** shared `HEXYBOT_DASHBOARD_ORIGIN=https://bot.example.org` and
register `https://bot.example.org/operator/callback` once. Follow the GitHub
sign-in steps below. Open `/operator` to choose from configured repositories
where GitHub confirms your current admin permission. Choose **Switch repository**
to return to the list. Each tab uses its own repository URL. HexyBot verifies
the installation, repository ID, name and admin permission on each visit and
submission. To enable controls for all shared repositories set
`HEXYBOT_DASHBOARD_ADMIN=true`. A prefixed value overrides that default.

Existing prefixed dashboard origins keep their dedicated hostname and callback
when different from the shared origin. Remove them to migrate to the switcher.
With neither a shared nor a dedicated origin the dashboard stays disabled.
The signed installation and repository IDs select webhook work independently
of the dashboard. Removing a repository pauses its queue. Suspending an
installation pauses all its queues.

### Run gateways for multiple organizations

Run a separate instance for each GitHub owner and installation. Each instance
has its own App, credentials, policy directory, data volume and HTTPS hostname.
The same public image can serve every instance.

1. Build the public image from the repository root with
   `docker build -f deploy/gateway.Dockerfile -t hexybot-gateway .`.
2. Copy [gateways.compose.yml](../deploy/gateways.compose.yml) into a private
   deployment directory. Create `alpha/policies` and `beta/policies` next to
   the file. Start with `alpha/policies/alpha.json` and
   `beta/policies/beta.json`, one repository policy for each instance.
   Make the policy files readable by container UID 1000.
3. Create `alpha/gateway.env` and `beta/gateway.env` in that directory with
   mode 0600. Set separate App, webhook and OAuth credentials in each file.
   Use the `HEXYBOT_REPO_ALPHA__` prefix for `alpha.json` and
   `HEXYBOT_REPO_BETA__` for `beta.json`. For each additional policy, use
   its uppercase filename stem in the prefix, even when it differs from
   the Compose service name. Preserve PEM line breaks
   with a single-quoted multiline value in the Compose environment file.
   Keep the internal listener at its default port of 8484.
4. Run `docker compose -f gateways.compose.yml up -d` from that private
   directory. Route each HTTPS hostname to its own loopback port in the
   example. Register each hostname's `/github` webhook and
   `/operator/callback` OAuth callback on its App.
5. Check each `/healthz`, deliver a signed ping through the corresponding
   GitHub App, and sign in to confirm the expected repository inventory
   before enabling work. For a rollback, use
   `docker compose -f gateways.compose.yml stop` to preserve both volumes.

Use separate hosts when organizations need isolation from each other's host
administrators. Both containers in this example share a trusted host.

### Shared resource limits

| Environment variable         | Default | Scope                                                                                                                 |
| ---------------------------- | ------: | --------------------------------------------------------------------------------------------------------------------- |
| `HEXYBOT_GLOBAL_WORKERS`     |       5 | Concurrent queue jobs and linked plan refreshes across this gateway                                                   |
| `HEXYBOT_WORKERS`            |       1 | Concurrent workers per repository, from 1 to 32. Override with a prefix such as `HEXYBOT_REPO_ALPHA__HEXYBOT_WORKERS` |
| `HEXYBOT_MAX_OPEN_DATABASES` |      32 | Open repository SQLite connections across the gateway                                                                 |
| `HEXYBOT_IDLE_MINUTES`       |      15 | Close idle connections on the next 30-second sweep                                                                    |

Use positive integers. Waiting workers take turns after each job. One job can
make multiple model calls. Interactive dashboard requests and provider sign-in
run independently. The gateway validates each policy and initializes each
database at startup, retaining policy and session state in memory. It closes
the least recently used connection when the pool fills. Idle queues check file
timestamps every five seconds so CLI writes and delayed retries can wake them.
Size the host for policy count, disk I/O, GitHub API quotas and job workload.
A large installation may need multiple GitHub API pages to verify permissions.

Each queue uses `<installation>-<repoId>.sqlite` in the data directory.
When migrating, stop the old gateway and back up its state first. Preserve
the original signing and encryption secrets and login directory. Move the
closed database and any WAL and SHM sidecars to the new names before starting
the new gateway. Restart after adding or changing policies. Budgets apply
per repository. All share a process and App key, so use separate
deployments for mutually untrusted operators.

### Self-hosted and HexyBot Cloud gateway settings

The multi-repository Node gateway defaults to `HEXYBOT_HOSTING=self-hosted`.
It needs no subscription, billing connection or HexyBot account. Use your own
App, callback origin, secrets and persistent storage. GitHub-only workflows
and the separate tracker worker do not consume these gateway settings.

The shared gateway accepts a trusted admission function from an embedding
service. This function checks each installation and repository ID before
ordinary work. Returning false or throwing blocks work. Suspension and
removal events still apply. No environment switch enables multi-tenant
hosting. Billing and customer signup belong in the hosting service.

Use [review context](knowledge.md#deploy-the-settings) to share approved MCP tools, skills and search providers across selected repositories in one installation. The [extension controls](knowledge.md#operate-the-gateway) let administrators check permissions, test connections, review spending and approve feedback reminders.

For each of `CMD_API_KEY`, `OPENAI_API_KEY` and `HEXYBOT_PI_API_KEY`, the
gateway selects the first defined value in this order for alpha.json:

1. `HEXYBOT_REPO_ALPHA__CMD_API_KEY` for the repository.
2. `HEXYBOT_INSTALLATION_123__CMD_API_KEY` for repositories in this installation.
3. `HEXYBOT_BACKEND_123__CMD_API_KEY` supplied by the operator for this installation.

Blank overrides fail startup. Authentication failures never trigger a lookup
in a lower scope. Existing explicit model rotation still applies. No unprefixed
model key is inherited. Keep state, subscription encryption and admin settings
separate per repository. The gateway cannot read GitHub Actions secrets.
To roll back, restore the previous repository keys and gateway version and restart.

**HexyBot Cloud production proposal**. Bind a customer to verified installations.
Use a separate gateway process and storage per customer behind Cloudflare,
with GitHub login and repository authorization on every dashboard request.
Use separate Linear workspace credentials and signed webhook routes per
customer. Reconcile verified billing events against the billing provider
before renewing grants. Deduplicate deliveries and persist usage per customer.
Keep standalone deployments independent of these services. Before migration,
stop the previous consumer and transfer its deduplication state. The existing
Cloudflare relay alone does not serve this dashboard or store queue state.

## GitHub sign-in for repository administrators

1. In the same GitHub App, register the [user authorization callback](https://docs.github.com/en/apps/creating-github-apps/registering-a-github-app/about-the-user-authorization-callback-url) at `https://bot.example.org/operator/callback`. Substitute your dedicated hostname. Set `HEXYBOT_DASHBOARD_ORIGIN=https://bot.example.org` with no trailing slash. Inject the App client ID and a separate client secret as `HEXYBOT_GITHUB_CLIENT_ID` and `HEXYBOT_GITHUB_CLIENT_SECRET`. Leave `HEXYBOT_DASHBOARD_PASSWORD` unset.
2. Proxy `/operator` and its subpaths over HTTPS preserving Host and Origin. Rate limit login requests. Disable caching and logging of query strings, cookies, request bodies and authorization headers. Keep the backend private. Set `HEXYBOT_DASHBOARD_ADMIN=true` for model enrollment and queue controls.
3. Visit `/operator` and choose **Sign in with GitHub**. HexyBot uses the [GitHub App user authorization flow](https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/generating-a-user-access-token-for-a-github-app) with PKCE. It checks [repositories accessible through that installation](https://docs.github.com/en/rest/apps/installations#list-repositories-accessible-to-the-user-access-token) for the configured ID, name and current admin permission on each request and before saving a login. The installer has no permanent privilege. Repository write access alone is insufficient. The policy owner list still controls issue approvals.
4. Choose **Manage model connections** to [connect subscriptions](codex.md#connect-other-subscriptions). **Sign out** removes the in-memory dashboard session. Sessions expire after 30 minutes or restart. GitHub errors, missing permissions or a repository beyond the first 1,000 accessible results deny access. Recheck the installation, then sign in again.

## Ask about an issue

Start on a regular open issue. Post one command as the entire comment from a configured human owner with current write access. The gateway re-reads the comment and issue from GitHub. Requests on pull requests and bot-authored issues are ignored.

- `@hexybot triage`, `@hexybot fix` and `@hexybot implement` start with a recommendation. In `triage` mode there are no code writes. Set `publicIntake` to true to process opened, edited or reopened issues without an owner command. This sends eligible issue titles and descriptions to your configured provider and posts responses on the issue. Review the disclosure risk first. Pattern checks cannot identify every secret.
- Choose an optional installation [personality](communication.md). Copy the full signed `REF` from each reply. Use `@hexybot answer REF additional details` to answer a clarification.
- In a write-enabled mode, `@hexybot approve REF` starts a draft only for an accepted request. When HexyBot recommends narrowing or declining, edit the issue to the intended scope and request `@hexybot triage` again. To intentionally override that advice and authorize the full original request, use `@hexybot approve-original REF`. The model’s alternative never becomes approved scope.
- `@hexybot reject REF` or `@hexybot cancel REF` closes the pending proposal and leaves the issue open. Use the admin command to cancel a queued or running job.
- `@hexybot ci` attaches failed run metadata and requires Actions read. `@hexybot dependencies` attaches blocked Dependabot PR metadata and requires pull requests read. Include the failure and reproduction in the issue. Neither command downloads logs. Partial, empty or changed evidence blocks the draft.
- `@hexybot upstream-port` reads a public upstream change through `src/tasks/upstream-port.ts` without sending downstream credentials (up to 50 files / 64 KB by default, listing skipped binary or truncated files explicitly and fitting the formatted diff inside the goal budget). Set `upstream` to an object with `repo` and immutable 40-character `base` and `head` commit SHAs from the upstream repository; a validated `BASE...HEAD` range in the instruction overrides the SHAs while keeping `repo` pinned. Workflow files are mapped to `.github/upstream-workflows/`. Specify the behavior to preserve in the downstream issue. HexyBot never merges upstream branches. Review licensing and attribution first.

## Enable verified drafts

Grant the App contents and pull requests write. Use a dedicated disposable Linux worker with a local Docker socket and preloaded trusted image. The host controls Docker and holds credentials. Restrict access to the host, container daemon, gateway configuration and App key. Use separate infrastructure for untrusted contributors. Keep required CI, branch protection and human review enabled.

Merge these settings into your policy, substituting your actual image digest, existing editable files and fixed test command. The verifier runs offline. Include dependencies in the image.

```json
{
  "mode": "approval",
  "paths": ["src/search.js"],
  "image": "example/verifier@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  "check": ["node", "--test", "test/search.test.js"],
  "codeOwners": true
}
```

`approval` requires a signed owner decision. `automatic` also requires `autoLabel`, for example `"small-fix"`. Before upgrading, choose a dedicated trigger label. Automatic policies reject `bug`, `enhancement`, `question`, `hexybot:watch` and `hexybot:stop` as triggers. Only an accepted issue with that label and an authorized owner as reporter can proceed automatically. Maintenance requests always require approval. A changed base or issue invalidates an existing approval. Owners can reject an obsolete proposal on an open issue. Refresh with a new owner command. Repeated approvals for identical work share one draft identity. If that draft was cancelled, update the request and obtain fresh approval. The failed decision appears in operator status.

With `codeOwners` enabled, the owner must also own every allowed target under `.github/CODEOWNERS` at the pinned base. The supported subset is `*`, exact paths like `/src/search.js` and rooted directory prefixes like `/src/` with direct `@user` handles. Last match wins. Unsupported patterns, teams, missing files and unmatched paths fail closed. Without this setting, the numeric allowlist and live GitHub permission still apply.

The [draft verifier](drafts.md) checks both the original and changed tree. A failing baseline blocks publication unless the [approved repair contract](drafts.md#owner-approved-exceptions) applies. The worker handles small repositories with at most 2,048 files, 32 MiB total, no submodules and only direct sibling links to regular files. Use at most eight approved editable files of 32 KiB each. Exclude tests and configuration that can weaken verification. Keep `hexybot/draft-*` reserved for this App. Drafts never merge automatically.

## Operate and recover

For a redeploy, send SIGTERM and let active jobs finish. Keep the SQLite
directory (including its WAL), policy and state secret across releases.
Check the dashboard or `admin status` before and after switching versions.
Queued work resumes on startup. Owner decisions and holds stay in place.

After a forced stop, the next queue poll after the 15-minute lease expires
can requeue triage, questions, comments and drafts under the same task ID.
The dashboard and `admin status` report the last automatic requeue time
(`recoveredAt` in Unix milliseconds). A retry requires the same policy,
remaining attempts and no repository write attempt or publication in progress.
Matching draft checkpoints survive. An unfinished model call may repeat and
previous spending still counts.

Other interrupted jobs, including notifications, jobs from versions without
recovery tracking and attempts that started a GitHub write (even a reaction),
show a failure for inspection. Check GitHub and any delivery destination
before retrying. A lost response can hide a successful write.

- `maxCalls` caps daily model calls across tasks. `perReporter` limits daily intake per reporter or command author. Reservations persist through failures and reset at UTC midnight. `maxAttempts` limits attempts including the first. A call cap does not guarantee a dollar cap. Set an account limit with your provider.
- Set `notify` to `slack`, `mattermost` or `webhook` and inject an HTTPS `HEXYBOT_NOTIFY_URL`. The default is `none`. Chat messages carry a task ID and status only. Generic receivers also get a stable delivery ID. Deduplicate on `Idempotency-Key`. A lost acknowledgement can cause a repeated chat message. Notification retries do not re-run inference. No inbound chat approvals are accepted.
- Set [stage-specific model profiles and credentials](orchestration.md#choose-the-model-by-task) to route triage and drafts independently. See [retry and restart](orchestration.md#resume-a-draft-or-start-over) for recovery.
- Use `admin pending` to recover a reference and `admin status` to identify failed jobs. Inspect partial GitHub effects before a manual retry. Up to 100 existing issue comments are searched for an App-authored marker. Longer threads require manual handling.
- `pause` stops new claims and blocks the next authorization check. `resume` reopens the installation if enabled. `rollback` pauses and cancels unfinished work, including held drafts. It leaves branches, PRs and comments intact. Revert the configuration or executable separately. In-flight external requests can still complete.
- `export` includes private queue data. Treat the output as confidential. `delete` requires a paused installation and the exact `installation/repoId` confirmation. It removes that tenant's queue and counters, including replay protection. Retire webhook secrets and old backups before reuse. It cannot erase data already delivered externally.

```sh
node dist/cli.js admin status /srv/hexy/policy.json /srv/hexy/tasks.sqlite
node dist/cli.js admin cost /srv/hexy/policy.json /srv/hexy/tasks.sqlite
node dist/cli.js admin pending /srv/hexy/policy.json /srv/hexy/tasks.sqlite
node dist/cli.js admin retry /srv/hexy/policy.json /srv/hexy/tasks.sqlite TASK_ID
node dist/cli.js admin cancel /srv/hexy/policy.json /srv/hexy/tasks.sqlite TASK_ID
```

See the [policy schema](../schema/installation.json), [maintenance reports](maintenance.md) and [manual tracker and MCP commands](connectors.md). External tickets and chat messages carry no GitHub approval authority.

GitHub REST reads carry rate-limit deadlines into the gateway's durable retry
policy. The gateway uses GitHub's retry or reset time when available and waits
at least a minute for a throttled response without a usable deadline. Write
attempts still use their existing reconciliation rules.

## Health and retention

The Node gateway emits JSON lines to stderr when its listener starts,
when a worker stops unexpectedly, and when linked work refresh fails. The
records contain stable event names and failure codes for the host collector.
They exclude repository names, policy values and exception messages.

Set `HEXYBOT_PORT` and `HEXYBOT_WORKERS` as decimal integers. Invalid
settings stop gateway initialization and report the variable name without
its value.

### Optional log export

For a gateway you operate, route its stderr to a private file named
`gateway.jsonl`. For Docker, use the host's log collection or redirect the
gateway process from a supervisor to that file. Mount the file read-only at
`/var/log/hexybot/gateway.jsonl` in an OpenTelemetry Collector using the
[example configuration](../deploy/gateway-otel.yaml). Supply the OTLP HTTP
base endpoint through `HEXYBOT_OTLP_ENDPOINT` and its full authorization
header through `HEXYBOT_OTLP_AUTHORIZATION` using operator-managed secrets.

The Collector discards unknown records and forwards only the named gateway
fields. Configure access and retention in your logging destination. This
example starts at the tail of the log file and is for operational monitoring.
Keep the SQLite queue and GitHub records for durable job history.

Run the offline smoke test with Docker to check the filter and field allowlist.
It uses a synthetic log file and disables container networking.

```sh
bash scripts/test-gateway-otel.sh
```

### Queue health

Run `hexybot admin health POLICY.json STATE.sqlite` under your existing
monitor. Exit 2 signals failed jobs, expired leases, ready jobs overdue
by 15 minutes, stale policy work or low or blocked capacity. It also
triggers at 90% of the daily call limit or a positive daily or monthly
spending limit. Exit 1
signals a command error. Only tenant-scoped counts and flags are printed.

Run `hexybot admin redact POLICY.json STATE.sqlite 30` to clear completed,
cancelled and rejected task payloads after 30 days. Choose 1 through 3650
days. Repeat until the count is zero. Each transaction processes at most
1000 records. Existing completed rows start their retention period on
upgrade. Task IDs remain for replay protection. Uncertain publications,
waiting and failed work need operator review. This logical redaction does
not securely erase SQLite pages, logs or external backups.

## Questions and implementation requests

Enable [natural conversations](communication.md#app-gateway-conversations)
to ask about a comment without remembering a command. The following commands
also work with natural conversations disabled.

Configured owners can comment on an open issue. For example, use
`@hexybot ask Where does pagination stop?`, then
`@hexybot plan How would we test the last page?`. Set the installation's
`contextPaths` to enable these read-only commands. The App posts its response
on the issue. Use only files appropriate for that audience and provider.
The queue keeps up to three previous exchanges in the next prompt, scoped
to the same installation, policy, owner, issue version and base commit.
Completed payloads stay on disk until the operator redacts them.

Use `@hexybot implement Add an empty-page test` or
`@hexybot fix Stop after the last page` to request a specific change.
The proposal repeats the instruction for review. An owner must approve
the signed proposal before implementation, even in automatic mode.
Use a single line of up to 600 characters. A question or plan never grants
edit authority. See [draft controls](drafts.md#context-and-revisions).

### Optional follow-ups for issue questions

With [plan checkboxes enabled](#pilot-a-plan-checkbox), an answer can offer
**Plan this fix** when the model identifies a concrete failure and cites an
excerpt from an allowed file. The answer and evidence come from the same
model call. Routine answers and diagnoses without supporting code should stay
quiet. The gateway offers at most one follow-up to a requester for the same
issue version and source commit, and stays quiet when they already have a
plan at that revision.

The original requester can check the box within 24 hours to use the existing
read-only planning route. The gateway rechecks permissions, the issue
version and the source commit before using the model budget. The resulting
plan can lead to a proposal. Drafting still requires separate approval.

#### Include a linked tracker ticket

For a private repository, a gateway operator can map a GitHub issue to one
external ticket. First configure the gateway process with the same
[scoped tracker configuration and read credentials](connectors.md#configure-external-trackers)
used for manual ticket reads. Then set `HEXYBOT_QUESTION_TICKETS` to a JSON
object keyed by installation ID, repository ID and issue number. For example,
the value below links installation 3, repository 7 and GitHub issue 5 to a
Linear issue.

```json
{
  "3/7#5": {
    "source": "linear",
    "id": "11111111-1111-4111-8111-111111111111",
    "sharedSummary": "The duplicate occurs when two records share a timestamp."
  }
}
```

Use `linear`, `trello` or `itsaplan` with the canonical ticket ID. Write
the `sharedSummary` for the repository's readers and its configured model
provider. HexyBot verifies the live ticket's scope and eligibility and gives
the model only the operator-approved summary and source, up to 1,600 UTF-8
bytes as JSON. The raw title and description stay out of the prompt.
When the ticket revision or mapping changes, HexyBot excludes previous
ticket-backed answers from the new context. An old checkbox cannot start a
plan against the new mapping.

If a configured lookup or summary is invalid or unavailable, HexyBot logs
the installation, repository and GitHub issue identifiers for the operator.
It answers using the available issue context and skips the follow-up offer.
Public repositories and PR discussions skip these lookups. The gateway
does not follow arbitrary links in issue text.

## Monitor the queue

The **Owner inbox** lists up to 50 of the oldest waiting triage decisions under the current policy across repositories you can see. Follow the issue link to respond. Existing owner checks still apply. For separate maintenance reports and optional chat summaries, see [engineering recipes](recipes.md).

For a local process without [GitHub login](#github-sign-in-for-repository-administrators),
set `HEXYBOT_DASHBOARD_PASSWORD` to a separate random password of at least
32 characters. Open `http://127.0.0.1:8484/operator` on the gateway host
with username `operator` and that password. Keep this route on loopback or
use an SSH tunnel. Expose only the webhook path through the public proxy.
Unset the password to disable the dashboard.

The default read-only page refreshes every 30 seconds. It shows the latest
50 jobs, draft stage, queue health and UTC model reservations. See the
optional [operator controls](#operator-controls-and-estimates) and
[reported usage](#reported-usage-and-cost) for pricing and administration.

Set `HEXYBOT_WORKERS` from 1 through 32 to process independent issues
concurrently. The default is 1. Only one job can run on a given issue at
a time. All workers share the installation's daily call budget. Provision
Docker capacity before increasing the worker count.

## Review candidates before publication

In approval mode, set `draftReviewers` to two or three distinct named
profiles other than the draft author. Each profile receives the approved
inputs and validated patch independently after the candidate passes
verification. Choose profiles allowed to process all of that data.
A concern can trigger another attempt within the shared `revisions` limit.
The new candidate must pass the checks and another review. Unresolved
concerns or invalid replies stop publication. Human approval and the
trusted verifier remain required.

Use this option with a single author and no `draftWorkers`. Allow at least
`(1 + revisions) * (1 + reviewer count)` model calls per draft plus
triage, retries and credential fallback. Gateway reservations enforce the
daily cap. GitHub Actions workflows reject this gateway-only setting.

## Track linked issues and stacked PRs

Experimental, with synthetic coverage. Add a `linked` plan or array of plans to the
trusted installation policy. This example runs in the web repository for
issue 5. The API PR gates the web draft. Both React PRs are tracked.

```json
{
  "linked": {
    "issue": 5,
    "gates": ["api"],
    "steps": [
      {
        "id": "api",
        "repo": "org/api",
        "repoId": 1,
        "pr": 11,
        "branch": "main",
        "checks": [{ "name": "CI", "app": 7 }],
        "needs": []
      },
      {
        "id": "types",
        "repo": "org/web",
        "repoId": 2,
        "pr": 12,
        "branch": "main",
        "checks": [{ "name": "CI", "app": 7 }],
        "needs": ["api"]
      },
      {
        "id": "ui",
        "repo": "org/web",
        "repoId": 2,
        "pr": 13,
        "branch": "main",
        "checks": [{ "name": "CI", "app": 7 }],
        "needs": ["types"]
      }
    ]
  }
}
```

The default limit is 32 unique steps per plan. Enter the final target branch for each PR.
Optional PR fields `owners`, `approvals` and `reviewers` select human IDs,
a minimum owner count and bot IDs for review advice. Without these fields,
only check and mergeability advice applies. The tracker flags a branch
needing retargeting. It never edits a PR. A merge to the declared branch
satisfies a PR after its prerequisites. For a ticket use `"issue": 17`
in place of `pr`, `branch` and `checks`. Only closure as completed counts.
Permission loss, uncertain reads and unmerged closures leave gates unsatisfied.

Give each repository its own read token in `HEXYBOT_READ_<repoId>` with
metadata and the required issues, pull requests and checks read permissions.
Use a separate environment and database per installation. Only include
repositories authorized for this operator. No model sees the linked records.

```sh
node dist/cli.js admin track policy.json tasks.sqlite
node dist/cli.js admin linked policy.json tasks.sqlite
```

The first command refreshes GitHub state. The second reads the last saved
snapshot. The gateway checks for due plans at startup and every 30 seconds.
An empty `gates` list leaves the root draft ungated. A queued draft for the root issue waits for
all named gates, including transitive dependencies. The worker retries after
the active interval without spending an attempt. Passing gates wake waiting drafts immediately. It checks gates again during draft
authorization. A stale approval or a gate lost during verification can stop
the run. Refresh approvals after changing policy. The gateway leaves merges and parent closure to owners.

### Configure tracking and budgets

Choose [webhook subscriptions](#check-app-access-and-webhook-subscriptions) for the work you track.
A signed event schedules a fresh GitHub read. The multi-repository gateway
also wakes plans referencing the enrolled source repository. Other sources
rely on polling. Identical dependencies share a read within one sweep.
Draft authorization always performs a separate check.

Changed plans refresh after five minutes by default. Unchanged plans back
off to an hour. Fully completed plans remain in SQLite and stop polling.
A matching issue or PR event can reactivate them even at capacity.
Use `admin track` to recover from missed events on archived plans.

Set these optional fields under `tracking` in the installation policy.
The defaults favor small installations. Size the budgets for the number
of repositories, checks and review pages each sweep reads.

| Setting           |  Default |       Maximum |
| ----------------- | -------: | ------------: |
| maxPlans          |       25 |          1000 |
| maxSteps          |      100 |          5000 |
| stepsPerPlan      |       32 |           256 |
| incomingRules     |       32 |          1000 |
| destinations      |        8 |            64 |
| workers           |        1 |            32 |
| activeSeconds     |      300 |         86400 |
| idleSeconds       |     3600 |        604800 |
| readsPerHour      |     3000 |        100000 |
| writesPerDay      |      500 |        100000 |
| callMicros        | disabled |    1000000000 |
| modelMicrosPerDay | disabled | 1000000000000 |

Use positive integers. Keep the active interval at least 30 seconds and
the idle interval at least as long. `HEXYBOT_WORKERS` overrides `workers`.
Budgets use UTC hours and days per tenant. Reads count GitHub requests
during tracking, including draft gate checks. Writes count worker GitHub
repository mutations, prerequisite creation reservations and peer dispatch
attempts. Feedback destinations and unrelated reads are outside these
budgets. Failed attempts consume capacity. Unavailable reads leave the
affected dependency unsatisfied.

For estimated model spending, set both `callMicros` and `modelMicrosPerDay`.
For example, 50000 and 5000000 reserve $0.05 per attempt against $5 per
day. The daily estimate must cover one call. The existing `maxCalls`
limit also applies. Actual provider charges can differ.

### Register plans while running

Save a single linked plan object in a file and register it locally.

```sh
node dist/cli.js admin add-plan policy.json tasks.sqlite plan.json
node dist/cli.js admin plans policy.json tasks.sqlite
```

The second command shows budgets, snapshots and polling state. Registration
is immutable and repeatable for the same definition. It rejects a new plan
while its draft runs. Archived plans free space for new registrations.
Static policy entries must always fit the configured limits. After a policy
revision, re-register stored plans before drafting those roots.

To enroll new issues automatically, put up to 32 templates in `tracking`.
An owner must open the issue with exactly one matching label. Templates
can observe existing issues and PRs. They cannot create issues or dispatch
work. The operator supplies all targets and gates.

```json
{
  "tracking": {
    "templates": [
      {
        "label": "needs-api",
        "steps": [{ "id": "api", "repo": "org/api", "repoId": 1, "issue": 17, "needs": [] }],
        "gates": ["api"]
      }
    ]
  }
}
```

### Multiple plans and automatic dispatch

The defaults allow 25 distinct roots and 100 total steps per policy. Step names are
local to a root. Gates, snapshots and notification sequences are independent.
The queue, pause switch and budgets remain shared. Cycles within a plan
and between local gated roots are rejected. Check dependencies spanning
multiple installations for cycles before enabling them.

For example, web installation 7, repository 2, can request work from API
installation 9, repository 1. Root 5 waits for API issue 11. Root 6 only
tracks issue 12. Neither an issue mention nor an ordinary tracking step
can trigger a handoff.

```json
{
  "linked": [
    {
      "issue": 5,
      "gates": ["api"],
      "steps": [
        { "id": "api", "repo": "org/api", "repoId": 1, "issue": 11, "needs": [], "dispatch": 9 }
      ]
    },
    {
      "issue": 6,
      "gates": [],
      "steps": [{ "id": "api", "repo": "org/api", "repoId": 1, "issue": 12, "needs": [] }]
    }
  ]
}
```

On the API gateway, allow only the expected installation, repository,
root and local ticket. Keep GitHub issues enabled. This permission is
independent of public intake.

```json
{
  "acceptDispatch": [{ "installation": 7, "repoId": 2, "root": 5, "issue": 11 }]
}
```

On a shared process, give the receiving repository a dedicated hostname. The shared operator hostname does not route peer dispatch. A single-repository gateway also supports the receiver.

1. Route HTTPS POST `/dispatch` to the API gateway. Set
   `HEXYBOT_PEER_9_1=https://api-gateway.example.test/dispatch` on the web
   gateway. Give it `HEXYBOT_READ_2` and `HEXYBOT_READ_1` for source and
   target reads. The API gateway uses its own App token.
2. Provision the same independent random secret of at least 32 characters
   as `HEXYBOT_DISPATCH_7_2_9_1` on both hosts. Use a different key per
   direction and pair. Keep clocks synchronized. The receiver checks the
   HMAC over the body and a 60-second freshness window.
3. Before starting the source gateway, run the following commands on its
   host. The pilot checks open dispatch tickets against the receiver and
   reads any configured native Figma node. It sends signed probes without
   enqueuing tasks, posting messages or printing content. A failed check
   exits nonzero. Use a disposable pair for the first real run.

```sh
node dist/cli.js admin pilot policy.json tasks.sqlite
node dist/cli.js admin track policy.json tasks.sqlite 5
node dist/cli.js admin linked policy.json tasks.sqlite 5
```

Omit the number to inspect every root. Only the running gateway sends
real requests. It waits for the step's prerequisites, checks the parent
is open and sends identifiers and a revision digest. The receiver checks
the current ticket and queues its ordinary triage job once per revision.
Its own approval mode, permissions and budgets govern drafts. An accepted
delivery means queued or already seen. It never satisfies the gate.
A failed send retries on a later poll. Check the step's `delivery` field
and the receiving queue. Closing the parent stops new sends. Cancel
already accepted work at the receiver.

For an issue created by an App, specify the exact numeric author ID as
`bot` on the receiving rule. To authorize creation before a number exists,
replace `issue` in that rule with `content` from the creation preview and
require `bot`. This permits any issue with that exact author, title and
body for the configured sender and root. Prefer a number when known.
Use `dispatch` on the creation step. The operator still approves creation.
A bot-authored ticket requires human approval for a draft.

### Create a prerequisite

A new step may use the following shape in place of an existing ticket.
Add its ID to the relevant `needs` or `gates` list.

```json
{
  "id": "backend",
  "repo": "org/api",
  "repoId": 1,
  "needs": [],
  "create": {
    "title": "Expose delivery estimate",
    "body": "Add a nullable estimate with a contract test."
  }
}
```

Review the target and text for the receiving audience. HexyBot applies the
[destination repository’s style](communication.md#repository-style) before
signing the preview. Use the preview’s `content` value for peer dispatch.
If a form or style change alters the text, preview again before approving.
Run the preview with
both read tokens. Inject a target-only issues write token in
`HEXYBOT_ISSUES_1` for the second command. Substitute the signed approval
from the preview. Only a trusted local operator should have this access.

```sh
node dist/cli.js admin prerequisite policy.json tasks.sqlite backend
node dist/cli.js admin prerequisite policy.json tasks.sqlite backend:APPROVAL
```

With several roots use `5/backend` and `5/backend:APPROVAL`. Links stay
private in SQLite by default. Set `"backlink": true` inside `create` to
include the parent URL in the new issue body. The preview includes the
exact text. Both repositories must be public at preview and creation. Repeating an approved
creation returns the recorded number. Keep step IDs stable and never reuse
one for different work. An interrupted write leaves a reservation. Inspect
GitHub, then configure the confirmed issue number explicitly. If no issue
exists, use a new step ID after verifying the original request failed.
Deleting state also deletes duplicate protection.

## Route and track feedback

Choose [where to post updates](communication.md#where-to-post-work-updates)
before routing events. For a low-volume chat channel, start with owner
decisions, blockers and failures. Keep routine progress on the ticket.

Use `notifications` with up to eight routes by default and omit the legacy `notify`
setting. Each route can filter by root GitHub issue number. The It's a Plan
route requires a fixed issue and ticket pair.

```json
{
  "notifications": [
    {
      "id": "TEAM",
      "type": "slack",
      "events": ["waiting", "failed", "blocked", "changes_requested"]
    },
    {
      "id": "QA",
      "type": "itsaplan",
      "issue": 5,
      "ticket": "QA-17",
      "events": ["started", "draft", "rejected", "cancelled"]
    },
    {
      "id": "CI",
      "type": "webhook",
      "events": ["checks_failed", "checks_passed", "step_merged", "merged"]
    }
  ]
}
```

- Supply each HTTPS URL through `HEXYBOT_NOTIFY_<ID>`. Supported types are
  `slack` (`hooks.slack.com`), `mattermost`, `itsaplan` and `webhook`. Chat
  receives issue number, opaque task ID, status and optionally a step ID.
  Choose non-sensitive identifiers.
- For It's a Plan, provide `HEXYBOT_PLAN_QA` as a bearer token for a trusted
  comment adapter accepting JSON fields `ticket`, `delivery` and `text`.
  The adapter must enforce workspace, project, current ticket access and
  deduplication. No native tracker status changes or inbound approvals.
- For a CI receiver, set `HEXYBOT_SIGN_CI` to an independent random secret
  of at least 32 characters. Verify `X-HexyBot-Signature` as `sha256=` plus
  the hex HMAC-SHA256 of `X-HexyBot-Timestamp` (Unix seconds), a dot and
  the raw request body. Check freshness and deduplicate by `Idempotency-Key`.
  JSON includes version 1, id, task, issue and status. Linked transitions
  include a snapshot sequence and step events can include step, repoId and
  sha. Treat alerts as advisory. Always recheck before acting.

Other events include `done` for a finished task stage, `pending` for linked
work in progress and `completed` for an issue-only plan. `merged` means
all steps in a plan containing PRs are satisfied. Polling can miss intermediate
changes. Each destination retries independently within `maxAttempts`.
Run `node dist/cli.js admin deliveries policy.json tasks.sqlite` to inspect
the latest 500 deliveries. Use `admin retry` with a failed delivery ID while
attempts remain. A lost acknowledgement can duplicate a message.

## Native Figma authorization

For a fixed design node, use this profile instead of the Figma MCP
gateway entry. It uses the [Figma REST OAuth flow](https://developers.figma.com/docs/rest-api/oauth-apps/).
Complete initial consent with a registered OAuth app and file content read
access. Inject `HEXYBOT_FIGMA_CLIENT_ID`, `HEXYBOT_FIGMA_CLIENT_SECRET` and
`HEXYBOT_FIGMA_REFRESH_TOKEN` from the installation secret store.

```json
{
  "diagnostics": [{ "service": "figma", "file": "ABC", "node": "1:2", "required": true }]
}
```

A matching ticket link enables the configured node only. The gateway
shares one in-memory refresh per policy, renews before expiry and drops
failed grants. Reconnect after revocation. Only node names, types and
dimensions for the node and up to eight children enter private context.
The pilot reads the pinned node directly. It does not grant remote MCP
client access or test Slack and tracker writes.

## Select private MCP context

For owner-commanded work in a private repository, add fixed read-only
[diagnostic gateways](connectors.md#mcp-diagnostics) to the policy.

```json
{
  "diagnostics": [
    {
      "service": "figma",
      "file": "ABC",
      "endpoint": "https://design.example.test/mcp",
      "tool": "read_design",
      "required": false
    },
    {
      "service": "cloudflare",
      "prefix": "workers/",
      "endpoint": "https://workers.example.test/mcp",
      "tool": "read_health",
      "required": true
    },
    {
      "service": "trigger",
      "prefix": "trigger/",
      "endpoint": "https://tasks.example.test/mcp",
      "tool": "recent_failures",
      "required": false
    }
  ]
}
```

Supply the corresponding bearer token for each configured gateway:
`HEXYBOT_MCP_FIGMA`, `HEXYBOT_MCP_CLOUDFLARE` or `HEXYBOT_MCP_TRIGGER`.
The gateways own upstream authentication, renewal, resource binding and
redaction. Tools receive empty arguments. Pin the design node, Worker or
Trigger.dev project, environment and task server-side. A Figma mention
requires a matching HTTPS file, design or prototype link for a read.
Cloudflare and Trigger.dev match configured editable paths.
Optional failures yield an unavailable marker. Required failures stop the
job. Use stable summaries under 1,600 JSON characters per tool. If the task
would exceed 3,900 characters, HexyBot replaces optional summaries with
omission markers and preserves required summaries. If those still exceed
the budget, shorten the task or required summaries and preview again. A
changed evidence digest blocks an approved draft. Only enable for content
safe for the model and repository readers. Use an owner command for a fresh
preview after evidence changes.

### Pull request questions

Owners can use `@hexybot ask` and `@hexybot plan` in the conversation of
an open same-repository PR targeting the default branch. Configure
`contextPaths` and grant Pull requests read access. HexyBot reads those
files at the PR head and keeps the last three exchanges for that owner,
PR version and head. It checks both revisions again before posting. These commands exclude forks,
inline replies and implementation requests on PRs.

On a bot-authored PR, the live issue and PR must identify the same bot on
a managed `hexybot/draft-` branch with a 32-character hexadecimal ID. The
App must match this installation’s App ID. When GitHub omits App attribution,
set `HEXYBOT_BOT_ID` to the trusted numeric bot account ID for that App.
Only a human owner with live permission can ask. Bot comments are ignored.

### Operator controls and estimates

The local dashboard shows daily model reservations for the past week.
Set `HEXYBOT_CALL_MICRO_USD` to the estimated cost per call in millionths
of a US dollar. This applies one rate to the displayed history, including
failed attempts. Check actual billing with your provider.

Set `HEXYBOT_DASHBOARD_ADMIN=true` with GitHub login or a local password to
enable pause, cancel, retry and redirect controls on the loopback address
`http://127.0.0.1:8484/operator` (adjust the port as configured). Keep this
listener private. Requests require same-origin forms and a short-lived token.
Resume through the existing operator procedure. A redirect cancels a queued
or running draft before publication and starts fresh triage for the same
issue with replacement instructions. It requires new approval. A running
call can finish, but the revoked lease cannot authorize subsequent writes.

### Searching code and history

Context search splits identifiers and recognizes common programming
synonyms locally. To cache hashed concepts and include history and pinned
public dependencies in owner questions and plans, add this optional policy.

```json
{
  "knowledge": {
    "history": true,
    "references": [
      {
        "repo": "example/library",
        "repoId": 22,
        "sha": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        "paths": ["src/"]
      }
    ]
  }
}
```

Configure a separate read credential `HEXYBOT_READ_22` for the example.
At most two repositories, four scopes each and two matching files
per reference are included. For up to three selected local paths, the
gateway searches the ten most recent commit subjects at the pinned SHA and
includes up to eight matches. It excludes commit bodies. The cache holds up
to 256 blob entries per tenant, keyed by policy and blob. Purging the tenant
deletes these terms. Protect the database as private metadata. This search
uses a fixed vocabulary and can miss unfamiliar concepts. When the index
is enabled, the search also compares up to three direct matches with other
approved files by cosine similarity. A related file must share at least
two uncommon terms. Direct matches rank first.

For private sources, add the numeric repository owner ID as `ownerId` on
the reference. Both repositories must be private and belong to that owner.
Disable automatic mode, public intake and incoming dispatch. Supply a
dedicated source read token named
`HEXYBOT_PRIVATE_READ_<installation>_<destinationRepoId>_<sourceRepoId>`.
This grants permission to share selected files with the model and the
destination audience. Use it only when everyone with destination access
may read the selected source material. The gateway checks both repositories
and never falls back to a public reference token.

### Private dependency updates

In a private repository with approval mode, public intake off and
`package.json` in `paths`, an operator can preapprove one direct npm
update. Use a separate `HEXYBOT_DEPENDABOT_READ` credential with read
access to Dependabot alerts for this repository. Configure the policy with
the exact alert, default branch SHA, package and stable versions.

```json
{
  "securityUpdate": {
    "alert": 42,
    "base": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    "name": "example",
    "from": "1.0.0",
    "to": "1.0.1"
  }
}
```

An owner posts `@hexybot security-update 42 <full-base-sha>` on an open
private issue. HexyBot checks the current owner, repository visibility,
base and open alert before writes. Only the first patched version reported
by GitHub is accepted. It changes a single exact version in the root
manifest, using no model, and runs the fixed baseline and candidate checks.
For an npm v3 lock with only the root and a simple registry leaf, also
approve `package-lock.json` and set `securityUpdate.integrity` to the
independently verified SHA-512 integrity of the patched tarball. Confirm
the new package has the same leaf metadata and no new dependencies.
The bot does not fetch registry metadata. Other npm lock layouts fail closed.

For Python set `securityUpdate.ecosystem` to `pip` and approve
`requirements.txt` instead. Use a normalized package name and a root file
of exact three-part pins, comments and blank lines. Includes, markers and
duplicate target pins are rejected. Ranges, linked gates and draft teams
are unsupported. The
job posts no issue reply or external status. A successful draft is visible
to repository readers and may trigger normal GitHub notifications. Review
the draft and check the alert again after merging. This mechanism is
unsuitable for embargoed issues requiring narrower access.

### Resume an interrupted gateway agent

For a trusted ACP agent with resume or load support, set
`HEXYBOT_ACP_RESUME=true`. An interrupted request stores its opaque session
reference in the tenant database. A retry requires the same job, policy,
profile, executable digest and prompt. Each launch gets a new empty directory.
The agent must support reopening from that directory. Changed inputs start
a separate session. Successful calls, cancellation and tenant purge remove
the relevant references. The external agent controls its own retention.
Use a separate agent account per tenant. Each retry consumes call budget.

### Reported usage and cost

For OpenAI, Command Code, Codex and Pi responses that include usage, the
dashboard totals input and output tokens per provider and model for seven
UTC days. Set `HEXYBOT_TOKEN_RATES` to a JSON map of USD per million input
and output tokens, for example
`{"openai/example":{"input":2,"output":8}}` using your contracted rates.
These illustrative values are not provider prices. A changed rate applies
to future responses only. Missing rates leave the response unpriced.
Separate flat call estimates include reservations even without a response.
Do not add the two estimates. Cache discounts, subscription costs and
provider billing adjustments are outside these calculations.
See [schedules and spending](providers.md#schedules-and-spending) for optional limits.
Redaction removes completed job accounting after at least 32 days to preserve
monthly totals. Purging a stopped tenant removes all its usage and quota data.

### From a plan to a verified draft

In approval mode the owner who requested an issue plan can use the signed
`@hexybot implement-plan <reference>` command in the reply. This starts
triage for the original question and proposed plan. The signature binds the
installation and policy. A different issue, owner, issue version or base
invalidates the handoff. Review the new proposal before approving a draft.
PR plans remain advisory. The authenticated operator dashboard retains the
last 32 draft stages with UTC times and attempt numbers for each recent job.

### Pilot a plan checkbox

Set `"planCheckbox": true` in an enabled approval-mode Node gateway
with GitHub issue commands and context paths configured. Restart with the
updated policy. The GitHub App must receive **Issue comment** webhook events.
Start in a disposable repository and use a synthetic issue.

1. As a configured owner, request a plan on the issue with
   `@hexybot plan TEXT`.
2. In the App’s comment, select **Prepare a proposal from this plan**.
   This requests triage under the existing budget. Check that one proposal
   appears, with no draft yet.
3. Use the separate signed approval on that proposal to authorize drafting.
   The typed `@hexybot implement-plan REF` command remains available,
   including for step annotations or clients that cannot edit bot comments.

The checkbox is for the original plan requester and accepts new requests
for 24 hours after publication. An accepted request can wait in the queue.
Replays and the equivalent command share one job. A checked box records
the requested action in the comment. Look for the proposal or check the
operator queue for its outcome. If the checkbox comment changed, the
requester can use the typed command once the checkbox job has failed. If a
request fails after the issue, policy
or branch changes, get a fresh plan. Clear the setting to retire the
checkbox route. Existing queued work is governed by the gateway’s current
policy and cancellation controls.

This pilot covers issue plans on the Node gateway. Actions-only and native
gateway installations use their existing commands and workflow inputs.

### Path-specific instructions and checks

An installation can attach instructions, Markdown references and additional
offline checks to approved target paths. This example assumes `docs/` is
already in `contextPaths` and a target in `src/` is in `paths`.

```json
{
  "workflows": [
    {
      "paths": ["src/"],
      "guidance": "Keep the public API compatible.",
      "documents": ["docs/api.md"],
      "checks": [["node", "--test", "test/api.test.js"]]
    }
  ]
}
```

The gateway and GitHub Actions draft job match all configured targets before generation. A trailing
slash selects a directory. Other paths match exactly. Up to eight profiles
may contribute up to four reference files and three extra commands in total.
The commands run after the primary check on both trees in isolated containers.
A failed extra check blocks publication.
To associate a mandatory candidate check with an acceptance criterion, use
`"criteria": [{"id":"preserve-zero","check":["node","--test","test/zero.test.js"]}]`
in a matching workflow profile. Up to three distinct IDs may apply to a
draft. Each trusted command runs on the candidate after the normal checks.
A failure blocks publication. Exit 42 identifies a reproducible failure to
the repair pass by criterion ID. The draft names the configured criteria
that passed on the verified tree. Criteria cover the behaviors the operator
configured. Other issue requirements still need maintainer review.
Instructions and files are untrusted
context for drafts and questions. They cannot grant write access or change
commands. To include history and shared references in drafts too, set
`knowledge.drafts` to true. Existing model input limits still apply. Manual dispatch in GitHub Actions rejects gateway-only
security rules and draft knowledge retrieval.

### Private source corrections

As an alternative to a dependency update, configure one `codeFix` in
approval mode on a private repository. Disable public intake, linked
dispatch and teams. Add the exact path to `paths` and give the gateway a
separate read-only `HEXYBOT_SCANNING_READ` credential for code scanning.

```json
{
  "codeFix": {
    "alert": 42,
    "base": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    "tool": "Example",
    "rule": "safe-mode",
    "path": "src/main.ts",
    "line": 2,
    "from": "const safe = false;",
    "to": "const safe = true;"
  }
}
```

An owner posts `@hexybot code-fix 42 <full-base-sha>` on a private issue.
The gateway rechecks the open alert, tool, rule, latest open instance,
default branch, commit, path and line. It applies the exact preapproved
line replacement locally without inference and checks the resulting bytes
again before publication. Keep the policy private. Run the scanner again
on the draft to establish whether the alert is fixed. HexyBot never closes
or dismisses the alert.

## Save to GitHub Actions

**Manage model connections → Save to GitHub Actions** is optional. Enable GitHub sign-in, `HEXYBOT_DASHBOARD_ADMIN=true` and `HEXYBOT_GITHUB_ACTIONS_SECRETS=true`. Restart after changing configuration. Approve only the [GitHub App permissions](https://docs.github.com/en/rest/actions/secrets) for destinations you need.

- **Repository** requires repository Secrets write and repository admin access. Use this for a private repository on GitHub Free. This also works for a personal repository.
- **Organization** requires organization Secrets write, Members read and an active organization owner who administers this repository. Only the current repository receives access by default. To share one value, set `HEXYBOT_ACTIONS_ORG_REPOSITORIES=701,702` to up to 100 approved numeric IDs including this repository. Use the same list on each participating gateway. The panel refuses to rotate existing secrets with different grants. Manage grant changes in GitHub. [GitHub Free excludes private repositories from organization secrets](https://docs.github.com/en/actions/how-tos/write-workflows/choose-what-workflows-do/use-secrets).
- **Protected environments** remain the recommended home for sensitive review credentials. A repository or organization secret can be used outside the protected job. Private repositories on GitHub Free also [lack environments](https://docs.github.com/en/actions/how-tos/deploy/configure-and-manage-deployments/manage-environments). Use gateway-side credentials for a private Free organization if workflow-level isolation is required. Use GitHub’s environment settings for branch restrictions. A same-name environment secret overrides a repository secret, which in turn overrides an organization secret.

Choose a destination and a configured model key or provider proxy. Enter a new value. The panel rechecks access and encrypts it with GitHub’s public key before sending it under your GitHub session. Saving replaces that secret, leaves gateway credentials unchanged and shows the workflow mapping. Check the trusted workflow before use. Never put the App private key or gateway state secret in this form. Basic password and local sessions have no publishing access.

## Read repository status over MCP

Run the [multi-repository gateway](#host-multiple-repositories-in-one-container)
even for one repository. Its optional `/mcp` endpoint supports
[Streamable HTTP](https://modelcontextprotocol.io/specification/2025-11-25/basic/transports)
with JSON responses. Use a client that supports bearer headers and MCP
2025-11-25. For the opposite direction, see
[connect an MCP tool](knowledge.md#connect-an-mcp-tool).

1. Generate a random 32-byte secret per client and repository. Give the
   client its lowercase hex encoding through a secret manager. Compute
   the SHA-256 digest of those 64 ASCII characters without a newline.
2. Set the gateway process variable `HEXYBOT_MCP_GRANTS` to a JSON object
   keyed by the lowercase hex digest. Each value contains numeric
   `installation`, `repoId` and `expires` (Unix milliseconds). Use a short
   lifetime. Restart to load the grants. Possession of a token authorizes
   reads until expiry or revocation, independent of the client's GitHub login.
   Invalid configuration stops startup. Each token has a separate allowance
   of 120 requests per minute per process. Unknown tokens share one allowance.
3. Proxy only the exact `/mcp` path over HTTPS. Rate limit requests, preserve
   the Origin header and disable header and body logging. Set the client's
   URL to `https://bot.example.org/mcp` and send `Authorization: Bearer`
   followed by a space and the client secret on every request. Browser
   origins, batches, writes and bodies over 16 KiB are rejected.

Call `hexybot_repository_status` without arguments to verify the repository
name, installation ID, repository ID and gateway status. Call
`hexybot_list_jobs` with `{}` or a filter such as `{"number":42}`. It returns
up to 50 recent triage, question and draft jobs for the current policy,
newest first. Check `partial` for additional matches. Only job type, issue
or PR number, status, attempt, creation time in milliseconds and recognized
draft stage can appear. No model, GitHub write or external lookup runs.

Stopped queues, disabled or stale policies and denied hosted grants block
access. To revoke a client, remove its digest and restart. Unset the variable
and remove the proxy route to disable the endpoint.
