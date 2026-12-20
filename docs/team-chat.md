# Team chat pilot

Run [the standalone service](../scripts/team-chat.ts) with Node 24 from a
[prepared checkout](../CONTRIBUTING.md#set-up-once). It handles one approved
channel and one Linear project per process. Slack and Mattermost work
independently. Run two instances with different ports, credentials and
databases to use both. There is no dependency on another bot, an AI
provider, a GitHub installation or a hosted service.

This is a command-based pilot tested with synthetic providers. Start in a
disposable project. Check who can read the channel, its history and the
Linear project, including guests. Everyone with channel access can see
thread updates. Use a dedicated channel where all readers may see issue
identifiers, states, build IDs and the proposed scope. Never submit secrets.

## Configure a channel

Save a private JSON file outside the checkout. Use provider user IDs, team
IDs and channel IDs. Linear uses an organization ID, private team ID and
project ID. Only the IDs under `members` can issue commands.

```json
{
  "provider": "slack",
  "app": "A100",
  "workspace": "T100",
  "channel": "C100",
  "bot": "U100",
  "members": {
    "U101": "owner",
    "U102": "manager",
    "U103": "qa",
    "U104": "designer",
    "U105": "graphics",
    "U106": "developer"
  },
  "linear": {
    "organization": "organization-id",
    "team": "team-id",
    "project": "project-id",
    "create": false
  }
}
```

For Mattermost set `provider` to `mattermost`, replace `app` with
`"origin": "https://chat.example.org"`, and use the Mattermost team as
`workspace`. Supply the bot user ID and replace all channel and member IDs.

Inject `CHAT_LINEAR` as a scoped Linear API key. Use a read-only key first.
Set `CHAT_SIGNING` and `CHAT_TOKEN` in the process environment.

- Slack uses the app signing secret and bot token. Subscribe to
  [app mentions](https://docs.slack.dev/reference/events/app_mention/)
  with `app_mentions:read`, allow `chat:write` and invite the bot. For
  plain `hexy` commands subscribe to the relevant message event with the
  corresponding history permission. Forward the unmodified
  [signed event body](https://docs.slack.dev/authentication/verifying-requests-from-slack/)
  to `/slack`. External shared events are rejected.
- Mattermost uses a dedicated
  [outgoing webhook](https://developers.mattermost.com/integrate/webhooks/outgoing/)
  token and bot access token. Select the approved public channel and the
  trigger word `hexy`. Forward to `/mattermost`. The bot needs permission to
  read posts and reply in the channel. It retrieves the original post to
  check the author, text, channel and thread before processing. This transport
  does not provide private-channel or direct-message intake.

```sh
CHAT_PORT=8490 node scripts/team-chat.ts /private/channel.json /private/team.sqlite
```

Expose only that POST path through an HTTPS proxy to the loopback listener.
Rate limit the endpoint, preserve headers and disable body logging. Use one
consumer per database. Stop the process before changing permissions and
restart with the new configuration. Queued requests lose authority on a role
or write-grant change. Revoke provider credentials separately when needed.

## Try one thread

Start with the first message and send the rest as replies. For a mentions-only
Slack app replace each `hexy` prefix with a bot mention.

```text
hexy scope Fix the profile header
hexy criterion The account name stays visible on a small screen
hexy criterion The avatar remains square with large text
hexy assign designer
hexy note Use the existing two-line name treatment
hexy assign graphics
hexy note Use the approved transparent avatar
hexy plan
hexy create
hexy status
```

Any mapped member can start a draft, add criteria and role-attributed notes,
preview the plan and check status. The preview strips markup and truncates
long content. Check the original messages before filing. Each draft holds
up to 20 criteria, 20 notes and 10,000 characters of combined detail.

- Only an owner or manager can choose `assign <role>`, `pause`, `resume`,
  `create` or `attach <Linear issue UUID>`. Assignment and pause affect
  local coordination and update delivery only. Attach an existing issue in
  a new thread to follow it without creating another. Attached issues do
  not import acceptance criteria. Threads do not automatically deduplicate
  similar requests across providers.
- Enable `linear.create` and supply a write-capable key to file the reviewed
  draft. Creation requires a criterion. The scope freezes on submission.
  HexyBot saves the issue UUID before sending it and looks it up before
  retrying. It does not set an execution label, assign a Linear user,
  change tracker state or grant permission to run code.
- A developer, manager or owner can submit `hexy build <40-character SHA>`
  on a created issue. QA records `hexy pass 1 <SHA>` or `hexy fail 1 <SHA>`
  per numbered criterion. Failed QA requires a different build. A changed
  build clears passes. These are human reports. The service does not
  independently verify the build or enforce deployment or tracker gates.
- `hexy status` refreshes Linear. Every five minutes the service checks up
  to 20 linked threads, oldest check first, and posts state-type changes
  to their original threads. It flags completion before QA acceptance.
  Different workflow states of the same type do not trigger an update.

### Notify a role contact

Add an optional `"contacts": {"designer": "U3", "graphics": "U4", "developer": "U5", "qa": "U2"}`
to the channel configuration. Replace each example with a provider user
ID already listed in `members` for that role. An explicit assignment
mentions that contact in the thread. A failed retest alerts the developer
and a worker retest request alerts QA. Missing or mismatched contacts
leave a plain reply. Mattermost needs permission to read the selected
user profile to resolve its current username. Contacts never grant roles
or tracker permissions.

## Require QA before the worker closes Linear

This optional gate applies to private Linear projects using the
[verified completion workflow](sources.md#finish-a-linear-issue-after-merge).
Use one chat service and one worker in a single trusted installation.
Set `"chatQA": true` on the Linear tracker binding **before** starting a
ticket. Only enable this for a project where every enrolled ticket is
created through the mapped chat service. The existing tag policy and
repository authorization still apply.

1. Give the worker read-only access to the channel configuration and chat
   database through `HEXYBOT_CHAT_CONFIG` and `HEXYBOT_CHAT_DB`. Each
   variable holds an absolute local path. The worker needs no chat tokens.
2. To post retest requests, set `CHAT_SOURCE_DB` on the chat service to the
   corresponding source worker database path. Grant read-only access.
   Both databases contain private installation data. Do not mount them
   across trust boundaries or grant either service write access to the
   other database.
3. After verified merge the source worker reports `awaiting-qa`. On its
   next poll the chat service asks the originating thread to test the
   merge commit. A developer confirms the installed build includes the
   requested commit before entering `hexy build` with that SHA. QA reports
   each numbered result against that same SHA.
4. The worker checks the current chat configuration, exact issue, title,
   description, private team, project, organization and verified merge SHA.
   It requires one matching thread and an active QA reviewer for every pass.
   A pause, failed retest or unsettled request in the Slack thread holds
   completion. Mattermost checks the whole channel because the webhook
   post still needs to be resolved to a thread. Inspect held messages before retrying. A rejected revision
   stays rejected even after selecting another build. A change to the
   ticket body, including formatting changes, requires reconciliation.

This gates the source worker's Done transition. The worker checks again
immediately before writing. A concurrent external change can still race
the tracker write. Other integrations can close issues independently.
No automatic rollback, reopening or release is implied. To disable the
gate, stop enrollment and reconcile in-flight tickets before changing the
binding. Keep the databases for recovery.

## Operate and recover

Use a private encrypted volume and restrict backups. SQLite stores draft
content, member IDs on pending commands, delivery receipts, issue IDs and
QA state. Successful delivery clears the queued text. Thread data and
receipts persist until the operator removes the database. Deletions can
lose retry protection. Back up the database before maintenance.

Repeated provider events share a receipt. A lost chat acknowledgement can
still produce a duplicate reply. Failed operations retry on the next drain
and stop after five attempts. Monitor stderr and inspect the local queue
without copying message text.

```sql
SELECT seq, retries, response IS NOT NULL AS reply_pending
FROM team_events WHERE payload IS NOT NULL OR retries < 0;
```

A negative retry count means a changed grant cancelled the command. For a
held request, stop the process and inspect the original thread and tracker.
Check whether a write landed before resetting the individual retry count
to zero. Preserve the receipt and issue UUID. To roll back, disable the
webhook, stop the service and revoke its credentials. Existing issues remain.

Run `node --test test/team-chat.test.ts` for the offline contract tests.
Verify real delivery, readback, retries and role revocation in an isolated
channel before widening access.
