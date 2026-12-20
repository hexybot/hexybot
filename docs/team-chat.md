# Team chat pilot

Run [the standalone service](../scripts/team-chat.ts) with Node 24 from a
[prepared checkout](../CONTRIBUTING.md#set-up-once), or run `hexybot chat CONFIG.json STATE.sqlite`
from the built CLI. One process can serve a single channel or a multi-channel
hub combining Slack and Mattermost against one shared SQLite database. There
is no dependency on another bot or a hosted service. Optional AI scoping uses
HexyBot's existing model adapters and stays strictly advisory.

This is a standalone pilot tested with synthetic providers and fake models.
Start in a disposable project. Check who can read each channel, its history
and the Linear project, including guests. Set `"audience": "restricted"` on
channels where readers should not see private PR URLs or repository paths.
Never submit secrets.

## Configure a single channel or multi-channel hub

Save a private JSON file outside the checkout. Use provider user IDs, team
IDs and channel IDs. Linear uses an organization ID, private team ID and
project ID. Only the IDs under `members` can issue commands or use interactive
actions.

Single-channel configurations continue to work as before. To serve Slack and
Mattermost together in one process and share one QA gate database with
[the source worker](../scripts/sources.ts), wrap them under `channels`:

```json
{
  "channels": [
    {
      "provider": "slack",
      "app": "A100",
      "workspace": "T100",
      "channel": "C100",
      "channels": ["C101"],
      "bot": "U100",
      "signingEnv": "CHAT_SLACK_SIGNING",
      "tokenEnv": "CHAT_SLACK_TOKEN",
      "appTokenEnv": "CHAT_SLACK_APP_TOKEN",
      "socketMode": false,
      "editableCard": true,
      "reactions": true,
      "scheduledDigest": { "hourUtc": 9, "daysOfWeek": [1, 2, 3, 4, 5] },
      "members": {
        "U101": "owner",
        "U102": "manager",
        "U103": "qa",
        "U104": "designer",
        "U105": "graphics",
        "U106": "developer"
      },
      "contacts": {
        "qa": "U103",
        "designer": "U104",
        "graphics": "U105",
        "developer": "U106"
      },
      "nudges": {
        "staleHours": 24,
        "maxNudges": 3,
        "quietStartUtc": 22,
        "quietEndUtc": 6
      },
      "ai": {
        "enabled": true,
        "personality": "friendly",
        "naturalLanguage": true
      },
      "linear": {
        "organization": "organization-id",
        "team": "team-id",
        "project": "project-id",
        "create": false,
        "authorize": false,
        "executeLabel": "label-id",
        "commentSync": false
      }
    },
    {
      "provider": "mattermost",
      "origin": "https://chat.example.org",
      "workspace": "T200",
      "channel": "C200",
      "bot": "U200",
      "botUsername": "hexybot",
      "websocket": true,
      "allowDirectMessages": true,
      "editableCard": true,
      "signingEnv": "CHAT_MM_SIGNING",
      "tokenEnv": "CHAT_MM_TOKEN",
      "members": {
        "U201": "owner",
        "U202": "qa",
        "U205": "developer"
      },
      "linear": {
        "organization": "organization-id",
        "team": "team-id",
        "project": "project-id",
        "create": false
      }
    }
  ]
}
```

Inject `CHAT_LINEAR` (or a per-channel `linear.linearEnv`) as a scoped Linear
API key. Use a read-only key first. Set `CHAT_SIGNING` and `CHAT_TOKEN` (or
per-channel `signingEnv` and `tokenEnv`) in the process environment.

- **Slack HTTP or Socket Mode:** Subscribe to
  [app mentions](https://docs.slack.dev/reference/events/app_mention/) with
  `app_mentions:read`, allow `chat:write` and invite the bot. For plain `hexy`
  commands and screenshot attachments (`file_share`), subscribe to channel
  message events. Turn on the **Home Tab** toggle under **App Home > Show Tabs**,
  then subscribe to `app_home_opened` to publish a personalized role dashboard
  via `views.publish`, and grant `reactions:write` when `"reactions": true`. Forward signed events to `POST /slack`, interactive
  Block Kit button callbacks to `POST /slack/actions` and `/hexy` slash
  commands to `POST /slack/commands`. Or set `"socketMode": true` with an
  app-level token in `CHAT_SLACK_APP_TOKEN` (`appTokenEnv`). External shared
  events are rejected. Valid signed events from unmapped users or other
  channels return HTTP `200` with no queued action.
- **Mattermost WebSocket or outgoing webhook:** Set `"websocket": true` and
  `botUsername` to connect over `/api/v4/websocket`, which supports public
  channels, private channels, group messages, direct messages (when
  `"allowDirectMessages": true`), `@hexybot` mentions and replies inside active
  threads without repeating `hexy`. For legacy public-channel-only setups,
  [outgoing webhooks](https://developers.mattermost.com/integrate/webhooks/outgoing/)
  continue to work at `POST /mattermost`; deleted or edited source posts cancel
  cleanly without blocking other threads or QA gates. Interactive message
  buttons post to `POST /mattermost/actions` with `X-HexyBot-Action-Token`.

```sh
CHAT_PORT=8490 node scripts/team-chat.ts /private/channel.json /private/team.sqlite
```

Check service health with `GET /healthz`. Expose only the webhook POST paths
through an HTTPS proxy to the loopback listener. Rate limit the endpoints,
preserve headers and disable body logging. Send `SIGTERM` or `SIGINT` for
graceful shutdown. Stop the process before changing permissions and restart
with the new configuration. Queued requests lose authority on a role or
write-grant change.

## Workflows across roles

Start with a command, bot mention or (when AI scoping is enabled) a natural
description. Multi-line messages and Slack `file_share` attachments are
supported.

```text
hexy scope Fix the profile header
hexy criterion The account name stays visible on a small screen
hexy criterion The avatar remains square with large text
hexy assign designer
hexy design Keep the two-line name treatment https://figma.com/file/example
hexy design-pass
hexy asset request Transparent square avatar 256x256
hexy asset deliver assets/avatar-v2.png
hexy claim iOS header layout
hexy pr https://github.com/example/app/pull/42
hexy plan
hexy create
hexy authorize
hexy build 310 aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
hexy pass 1 310
hexy status
```

- **Scoping and live editing:** Any mapped member can start a draft, add
  criteria and role-attributed notes, preview `hexy plan`, inspect `hexy status`
  or run channel-wide queries (`hexy blocked`, `hexy needs-me`, `hexy digest`).
  Owners and managers can edit or remove criteria (`hexy edit criterion <n> <text>`,
  `hexy remove criterion <n>`), run `hexy resync` to reconcile Linear scope,
  `hexy split <title>` to create a linked child issue while keeping the parent
  open, or `hexy attach <DEV-42|URL|UUID>` to follow an existing issue and
  import its numbered criteria. Editing scope resets stale QA passes and syncs
  Linear so the QA gate stays consistent.
- **Separate filing and execution authority:** `hexy create` files the reviewed
  draft without setting an execution label. Only an owner or manager can run
  `hexy authorize` when `linear.authorize` and `linear.executeLabel` are
  configured, adding the execution label while preserving existing human labels.
- **Design, graphics and engineering handoffs:** Designers record decisions with
  `hexy design <decision> [https-url]` and sign off with `hexy design-pass` or
  `hexy design-fail [reason]`. Teams request artwork with
  `hexy asset request <spec>` (routing to `graphics`) and graphics delivers with
  `hexy asset deliver <ref>` (routing back to `developer`). Developers record
  partial or full ownership with `hexy claim [scope]` and `hexy release`, and
  link pull requests with `hexy pr <github-pr-url>`.
- **Build labels and QA:** Developers, managers or owners submit
  `hexy build <sha>` or `hexy build <label> <sha>` (for example TestFlight or
  EAS build numbers). Registered build labels work with `hexy build <label>`,
  `hexy pass <n> [build]` and `hexy fail <n> [build] [reason]`. Failed QA
  rejects the underlying 40-character SHA, alerts the developer and optionally
  posts a Linear comment when `linear.commentSync` is enabled.
- **Editable status cards and interactive buttons:** Set `"editableCard": true`
  to keep one updated status card per thread (`chat.update` on Slack,
  `PUT /api/v4/posts/{id}` on Mattermost) with contextual buttons, while
  explicit handoffs and failures still post distinct thread replies.
- **Advisory AI scoping:** Set `ai.enabled` and inject `CHAT_AI_PROVIDER` and
  `CHAT_AI_KEY` (optional `CHAT_AI_MODEL`) to enable conversational scoping
  backed by Linear duplicate search and repository discovery. Model output is
  strictly advisory and never creates issues, authorizes execution or passes QA;
  a mapped member adopts suggestions with `hexy apply-proposal`.
- **Trackers (Linear or It's a Plan):** Each channel binds to either `linear`
  or `plan` (`endpoint`, `tenant`, `project`, optional `defaultColumn`,
  `create`, `authorize`, `executeLabel`, `commentSync`, `tokenEnv` defaulting
  to `CHAT_PLAN`). Private board/team checks apply to both trackers.
- **GitHub PR inspection and repository discovery:** Add optional top-level
  `"github": { "tokenEnv": "CHAT_GITHUB_TOKEN" }` (read-only GitHub token) and
  `"repos": [{ "name": "app", "path": "/private/repo", "ref": "HEAD", "areas": [...] }]`
  to a hub configuration so `startTeamChatServer` polls PR check runs and
  grounds advisory AI scoping automatically.
- **Reactions, Slack App Home, scheduled digests and cross-provider linking:**
  Set `"reactions": true` for best-effort `eyes` / `white_check_mark` feedback
  on Slack and Mattermost. Add `"scheduledDigest": { "hourUtc": 9, "daysOfWeek": [1, 2, 3, 4, 5] }`
  to post deduplicated channel digests once per UTC slot. When both Slack and
  Mattermost follow the same issue in one shared SQLite database, `status`
  reports linked partner threads and QA retest prompts deduplicate across
  providers so testers are not double-paged.
- **Polling, PR checks and nudges:** Every five minutes the service checks up
  to 20 linked threads, reporting Linear workflow state-name transitions (such
  as `Ready to fix` to `In Review` to `Ready for QA`), PR CI changes and
  installable build readiness. Optional `nudges` remind overdue assigned roles
  while respecting UTC quiet hours and `maxNudges`.

### Notify a role contact

Add `"contacts": {"designer": "U3", "graphics": "U4", "developer": "U5", "qa": "U2"}`
to a channel configuration. Each value must match a provider user ID listed in
`members` for that role. Explicit assignments, failed QA, rejected designs,
asset requests/deliveries and retest requests mention the mapped contact.
Contacts never grant roles or tracker permissions.

## Require QA before the worker closes Linear

This optional gate applies to private Linear projects using the
[verified completion workflow](sources.md#finish-a-linear-issue-after-merge).
Set `"chatQA": true` on the Linear tracker binding **before** starting a
ticket. Both single-channel and multi-channel hub configs work with
`HEXYBOT_CHAT_CONFIG` and `HEXYBOT_CHAT_DB`, so tickets created in either Slack
or Mattermost can satisfy the same source worker gate.

1. Give the worker read-only access to the chat configuration and SQLite
   database through `HEXYBOT_CHAT_CONFIG` and `HEXYBOT_CHAT_DB`. The worker
   needs no chat tokens.
2. Set `CHAT_SOURCE_DB` on the chat service to the source worker database path
   with read-only access so `poll()` can request QA after a verified merge.
3. After verified merge the worker writes `qa_requests` and reports
   `awaiting-qa`. Once an installable build is ready, the chat service prompts
   the thread to verify it. QA passes each criterion against that build or SHA.
4. Before closing Linear, `chatAccepted()` checks the exact issue, title,
   description (`scopeHash`), private team, project, organization, verified
   merge SHA and active QA reviewer for every criterion. A pause, failed retest
   or unsettled thread event holds completion.

## Operate and recover

Use a private encrypted volume and restrict backups. SQLite stores draft
content, member IDs on pending commands, delivery receipts, build label
mappings, issue IDs and QA state. Successful delivery clears queued payloads.

```sql
SELECT seq, retries, response IS NOT NULL AS reply_pending
FROM team_events WHERE payload IS NOT NULL OR retries < 0;
```

`retries = -1` means a changed role or permission grant cancelled the command.
`retries = -2` means a Mattermost webhook source post was deleted or edited
before processing and cancelled cleanly. Failed transient deliveries retry per
thread without blocking unrelated threads and stop after five attempts.

Run `node --test test/team-chat.test.ts test/team-chat-workflows.test.ts test/team-chat-extras.test.ts` for
the offline contract and workflow tests.
