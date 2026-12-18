# Run the HexyBot GitHub App

Use the [review Action](review.md) for PR reviews alone. Add this optional Node 24 service when you want issue conversations, durable decisions or draft pull requests. One process serves one GitHub installation and repository. Run it on a trusted host with a local disk. No Kubernetes cluster or hosted HexyBot account is required.

This is an experimental implementation tested against synthetic webhooks, GitHub responses and verifier commands. Start with a disposable repository and triage only. The live installation and Docker pilot remain opt-in.

See [provider setup](providers.md) for ordered credentials, Codex device login, ACP agents and task-specific models.

## Connect a repository

1. [Register a GitHub App](https://docs.github.com/en/apps/creating-github-apps/registering-a-github-app/registering-a-github-app) for your account or organization. Install it on the selected repository. Grant metadata read, contents read and issues write. Subscribe to issues and issue comments. Installation removal and suspension stop the queue. The App name can differ from the literal command prefix `@hexybot`.
2. Copy [the disabled example](../examples/installation.json) outside the checkout. Set the exact `repo`, numeric repository ID, installation ID and numeric owner user IDs. The installation ID appears in the installation settings URL. GitHub's repository and user API responses include `id`. Keep the policy, database and exports in a private directory on an encrypted volume. Assign each installation its own credentials, directory and port.
3. Inject `HEXYBOT_APP_ID`, `HEXYBOT_PRIVATE_KEY` (multiline RSA PEM), `HEXYBOT_WEBHOOK_SECRET` and `HEXYBOT_STATE_SECRET` from your secret manager. Generate two independent random secrets of at least 32 characters. Set the first as the App webhook secret. Keep the second stable across restarts. Set `CMD_API_KEY` for Command Code or configure `"provider": "openai"` with `OPENAI_API_KEY`. An optional `model` overrides the provider default. Never use secrets from an issue or a PR checkout.
4. From a [trusted build](review.md#build-once), check the effective policy. Set `enabled` to true when ready and run the gateway. Point an HTTPS reverse proxy at `127.0.0.1:8484/github`. Configure the public URL as the App webhook. Preserve the exact request bytes and GitHub headers, limit traffic and reject bodies over 1 MiB. Set `HEXYBOT_PORT` to change the listener.

```sh
node dist/cli.js admin config /srv/hexy/policy.json /srv/hexy/tasks.sqlite
node dist/cli.js gateway /srv/hexy/policy.json /srv/hexy/tasks.sqlite
```

The gateway checks the [webhook signature](https://docs.github.com/en/webhooks/using-webhooks/validating-webhook-deliveries) before parsing. It queues work on disk and responds with HTTP 202. Inspect `admin status` for the outcome. A successful delivery alone does not establish that the job ran. A policy revision change stops processing. Restart after reviewing changes. Jobs and signed decisions remain tied to their original policy.

## Ask about an issue

Start on a regular open issue. Post one command as the entire comment from a configured human owner with current write access. The gateway re-reads the comment and issue from GitHub. Requests on pull requests and bot-authored issues are ignored.

- `@hexybot triage`, `@hexybot fix` and `@hexybot implement` start with a recommendation. In `triage` mode there are no code writes. Set `publicIntake` to true to process opened, edited or reopened issues without an owner command. This sends eligible issue titles and descriptions to your configured provider and posts responses on the issue. Review the disclosure risk first. Pattern checks cannot identify every secret.
- HexyBot can accept, narrow, decline or ask for clarification. Copy the entire signed reference from the reply. Send `@hexybot answer REF additional details` to resume a clarification. An owner can use `@hexybot approve REF` to proceed in a write-enabled mode, including overriding a recommendation to decline. `@hexybot reject REF` or `@hexybot cancel REF` closes a pending decision. Use the admin command to cancel a queued or running job.
- `@hexybot ci` attaches failed run metadata and requires Actions read. `@hexybot dependencies` attaches blocked Dependabot PR metadata and requires pull requests read. Include the failure and reproduction in the issue. Neither command downloads logs. Partial, empty or changed evidence blocks the draft.
- `@hexybot upstream-port` reads a small public upstream patch without sending downstream credentials. Set `upstream` to an object with `repo` and immutable 40-character `base` and `head` commit SHAs from the upstream repository. Specify the behavior to preserve in the downstream issue. The model receives the upstream diff and selected downstream files. HexyBot never merges upstream branches. Review licensing and attribution first.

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

`approval` requires a signed owner decision. `automatic` also requires `autoLabel`, for example `"small-fix"`. Only an accepted issue with that label and an authorized owner as reporter can proceed automatically. Maintenance requests always require approval. A changed base or issue invalidates an existing approval. Refresh with a new owner command. Repeated approvals for identical work share one draft identity.

With `codeOwners` enabled, the owner must also own every allowed target under `.github/CODEOWNERS` at the pinned base. The supported subset is `*`, exact paths like `/src/search.js` and rooted directory prefixes like `/src/` with direct `@user` handles. Last match wins. Unsupported patterns, teams, missing files and unmatched paths fail closed. Without this setting, the numeric allowlist and live GitHub permission still apply.

The [draft verifier](drafts.md) checks both the original and changed tree. A failing baseline blocks publication unless the [approved repair contract](drafts.md#owner-approved-exceptions) applies. The worker handles small repositories with at most 2,048 files, 32 MiB total, no submodules and only direct sibling links to regular files. Use at most eight approved editable files of 32 KiB each. Exclude tests and configuration that can weaken verification. Keep `hexybot/draft-*` reserved for this App. Drafts never merge automatically.

## Operate and recover

- `maxCalls` caps daily model calls across tasks. `perReporter` limits daily intake per reporter or command author. Reservations persist through failures and reset at UTC midnight. `maxAttempts` limits attempts including the first. A call cap does not guarantee a dollar cap. Set an account limit with your provider.
- Set `notify` to `slack`, `mattermost` or `webhook` and inject an HTTPS `HEXYBOT_NOTIFY_URL`. The default is `none`. Chat messages carry a task ID and status only. Generic receivers also get a stable delivery ID. Deduplicate on `Idempotency-Key`. A lost acknowledgement can cause a repeated chat message. Notification retries do not re-run inference. No inbound chat approvals are accepted.
- Set [stage-specific model profiles and credentials](orchestration.md#choose-the-model-by-task) to route triage and drafts independently. See [retry and restart](orchestration.md#resume-a-draft-or-start-over) for recovery.
- Use `admin pending` to recover a reference and `admin status` to identify failed jobs. A worker that loses its lease leaves the job eligible for manual retry after 15 minutes. Inspect any partial GitHub effects first. Up to 100 existing issue comments are searched for an App-authored marker. Longer threads require manual handling.
- `pause` stops new claims and blocks the next authorization check. `resume` reopens the installation if enabled. `rollback` pauses and cancels unfinished work. It leaves branches, PRs and comments intact. Revert the configuration or executable separately. In-flight external requests can still complete.
- `export` includes private queue data. Treat the output as confidential. `delete` requires a paused installation and the exact `installation/repoId` confirmation. It removes that tenant's queue and counters, including replay protection. Retire webhook secrets and old backups before reuse. It cannot erase data already delivered externally.

```sh
node dist/cli.js admin status /srv/hexy/policy.json /srv/hexy/tasks.sqlite
node dist/cli.js admin cost /srv/hexy/policy.json /srv/hexy/tasks.sqlite
node dist/cli.js admin pending /srv/hexy/policy.json /srv/hexy/tasks.sqlite
node dist/cli.js admin retry /srv/hexy/policy.json /srv/hexy/tasks.sqlite TASK_ID
node dist/cli.js admin cancel /srv/hexy/policy.json /srv/hexy/tasks.sqlite TASK_ID
```

See the [policy schema](../schema/installation.json), [maintenance reports](maintenance.md) and [manual tracker and MCP commands](connectors.md). External tickets and chat messages carry no GitHub approval authority.

## Health and retention

Run `hexybot admin health POLICY.json STATE.sqlite` under your existing
monitor. Exit 2 signals failed jobs, expired leases, ready jobs overdue
by 15 minutes, stale policy work or an exhausted daily budget. Exit 1
signals a command error. Only tenant-scoped counts and flags are printed.

Run `hexybot admin redact POLICY.json STATE.sqlite 30` to clear completed,
cancelled and rejected task payloads after 30 days. Choose 1 through 3650
days. Repeat until the count is zero. Each transaction processes at most
1000 records. Existing completed rows start their retention period on
upgrade. Task IDs remain for replay protection. Uncertain publications,
waiting and failed work need operator review. This logical redaction does
not securely erase SQLite pages, logs or external backups.

## Questions and implementation requests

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

## Monitor the queue

Set `HEXYBOT_DASHBOARD_PASSWORD` to a separate random password of at least
32 characters. Open `http://127.0.0.1:8484/operator` on the gateway host
with username `operator` and that password. Keep this route on loopback or
use an SSH tunnel. Expose only the webhook path through the public proxy.
Unset the password to disable the dashboard.

The page refreshes every 30 seconds. It shows the latest 50 jobs, draft
stage, queue health and today's UTC model reservations. Reservations count
calls, not currency. Use the existing local administration commands for
pause, resume, cancellation and retry.

Set `HEXYBOT_WORKERS` from 1 through 4 to process independent issues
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
daily cap. Hosted workflows reject this gateway-only setting.
