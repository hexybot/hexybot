# Read-only connectors

Run the connector with Node 24 after building HexyBot.

```sh
node dist/cli.js connect <operation> <config.json> <input.json>
```

Keep configuration under operator control. Select a configuration through an
authenticated installation mapping before invoking the CLI. The input's
`tenant` must match the configured tenant, but the input field itself carries
no authorization. Use separate read-only credentials restricted to the intended
workspace, board, project, or account. Configured credential fields hold
environment variable names.

HTTP requests forbid redirects and time out after five seconds per request,
including response reads. Each response and webhook body is capped at 256 KiB.
Errors omit provider bodies and request details. Returned strings redact exact
and URI-encoded copies of the credentials used by the connector. Treat ticket
text and diagnostic results as untrusted and potentially sensitive.

## Ticket lookup

Use operation `ticket` with input such as
`{"tenant":"workspace-id","id":"ENG-42"}`. Success returns
`{"id":"provider-id","title":"…","description":"…"}`.

- Linear uses the organization ID as `tenant` and the team UUID as `scope`.
  Set `tokenEnv` to the credential reference and `oauth: true` for a bearer
  token. Look up an issue by UUID or identifier.
- Trello uses the workspace ID as `tenant` and the full board ID as `scope`.
  Set `keyEnv` and `tokenEnv` to the credential references. Look up a card by
  card ID or short link.
- It's a Plan uses deployment-defined organization and project IDs as
  `tenant` and `scope`. Supply the HTTPS endpoint, bearer `tokenEnv`, and
  field mapping.

For an It's a Plan deployment, the configured endpoint is a collection URL.
The connector appends the ticket ID as one path segment and expects a flat JSON
object. A deployment that serves a different shape can expose this contract
through a trusted read-only adapter. The five mapped fields must be distinct.
IDs and title are strings. Description is a string or null.

```json
{
  "provider": "itsaplan",
  "tenant": "workspace-id",
  "scope": "project-id",
  "endpoint": "https://tickets.example.test/api/tickets",
  "tokenEnv": "PLAN_READ_TOKEN",
  "fields": {
    "id": "ticketId",
    "tenant": "organizationId",
    "scope": "projectId",
    "title": "summary",
    "description": "details"
  }
}
```

## Webhook verification

Use operation `webhook` with input containing `tenant`, `body` as the
original UTF-8 request body string, and `signature` as the provider header
value. Preserve whitespace and avoid reserializing the payload before
verification. Configure `provider`, `tenant`, `scope`, `signingSecretEnv`,
and `actorIds` for each installation.

- Linear verifies `Linear-Signature`, checks the signed timestamp within
  60 seconds of the local clock, and accepts issue events matching the
  organization, team, configured `webhookId`, and actor allowlist.
  [Linear webhook documentation](https://linear.app/developers/webhooks)
- Trello verifies `X-Trello-Webhook` against the raw body followed by the exact
  configured `callbackUrl`. Use a board webhook with workspace and board IDs
  present in the signed model and board and card IDs in the signed action.
  The result includes the action ID for consumer-side deduplication.
  [Trello webhook documentation](https://developer.atlassian.com/cloud/trello/guides/rest-api/webhooks/)

The command returns verified actor and ticket IDs. Verification is stateless.
A receiver that dispatches work must handle duplicate deliveries and authorize
that dispatch separately. It's a Plan webhook verification requires a
deployment-specific signing contract.

## MCP diagnostics

Use operation `mcp` with `{"tenant":"workspace-id","tool":"read_worker_health"}`
or select another configured tool. Configuration authorizes each tool by exact
name and fixes its arguments. Use a trusted gateway that enforces read-only
credentials and binds the account or project server-side. The `readOnly`
flag records the operator's approval of those semantics.

These are examples for operator-managed gateways. Expose
`read_worker_health` as a fixed Cloudflare Workers observability query with
account-scoped read permissions.
[Cloudflare Workers observability](https://developers.cloudflare.com/workers/observability/)

```json
{
  "tenant": "workspace-id",
  "endpoint": "https://cloudflare-diagnostics.example.test/mcp",
  "tokenEnv": "CLOUDFLARE_GATEWAY_TOKEN",
  "tools": {
    "read_worker_health": {
      "readOnly": true,
      "arguments": { "worker": "example-worker" }
    }
  }
}
```

For Firebase, expose `firebase_get_project` through a gateway backed by a
Firebase MCP instance pinned to one project and read-only credentials.
[Firebase MCP server documentation](https://firebase.google.com/docs/ai-assistance/mcp-server)

```json
{
  "tenant": "workspace-id",
  "endpoint": "https://firebase-diagnostics.example.test/mcp",
  "tokenEnv": "FIREBASE_GATEWAY_TOKEN",
  "tools": {
    "firebase_get_project": { "readOnly": true, "arguments": {} }
  }
}
```

The gateway must support MCP 2025-11-25 Streamable HTTP and bearer
authentication. The client performs initialization and calls one tool.
It accepts JSON and SSE responses and forwards the negotiated session ID.
[Streamable HTTP specification](https://modelcontextprotocol.io/specification/2025-11-25/basic/transports)

## Draft from an existing QA ticket

Keep test execution and reporting in your QA system. An authorized maintainer
can use the [draft workflow in GitHub Actions](drafts.md#run-a-draft-entirely-on-github-actions)
to work directly from an existing ticket. HexyBot checks the proposed fix with
the repository verifier. It leaves ticket creation, updates and closure to your
team. The dispatcher can use the [manual handoff example](communication.md#read-a-handoff). The separate [Linear submission workflow](linear-qa.md) is optional.

### Include reviewed QA evidence

For a single-owner manual draft in a private repository, use the optional
`qa_evidence` workflow input to supply up to 1,200 UTF-8 bytes of reviewed
reproduction notes. This works with GitHub Issues and the external trackers
below. Use a workflow pinned to a HexyBot revision that supports this input.
The title, description, notes and section heading must fit within the
3,900-character hosted goal limit. Shorten the notes or ticket if the preview
exceeds this limit.

Capture expected and observed behavior, the environment and build, and what
the verifier should assert. For a device or design issue, include the platform
and approved baseline. For an intermittent or provider issue, include
reproducible conditions or the result of an authorized retest. Use synthetic
accounts and omit raw logs, credentials, customer data and private upload URLs.
Confirm the repository is private before entering the notes. GitHub receives
the workflow input on dispatch, and an approved model can receive it with
the ticket. The job summary shows that evidence was included.

Preview with the evidence first and confirm that the job summary says the
approval digest includes it. Dispatch again with exactly the same evidence
and the preview digest. Editing or removing the evidence invalidates approval.
The repository still controls file scope, checks and any required native or
staging workflows. If the report needs more investigation, use the existing
[clarification and approval flow](drafts.md#clarify-a-bug-report).

### Configure external trackers

GitHub Issues works without tracker settings. In a **private repository**, add
only the providers you use to the Actions variable `HEXYBOT_TRACKERS`. Each
entry selects one team, project or board and the state IDs eligible for
work. Replace these placeholders with your own IDs and adapter URL.

```json
{
  "linear": {
    "tenant": "organization-id",
    "scope": "team-id",
    "states": ["ready-state-id"]
  },
  "itsaplan": {
    "tenant": "organization-id",
    "scope": "project-id",
    "states": ["ready"],
    "endpoint": "https://adapter.example.org/tickets",
    "fields": {
      "id": "key",
      "tenant": "organization",
      "scope": "project",
      "title": "summary",
      "description": "details",
      "state": "status",
      "revision": "version",
      "private": "restricted"
    }
  },
  "trello": {
    "tenant": "workspace-id",
    "scope": "board-id",
    "states": ["ready-list-id"]
  }
}
```

| Source   | Read-only Actions secrets                      | Dispatch ID         |
| -------- | ---------------------------------------------- | ------------------- |
| github   | Built-in workflow token                        | Issue number        |
| linear   | `HEXYBOT_LINEAR_READ`                          | Full issue UUID     |
| itsaplan | `HEXYBOT_PLAN_READ`                            | Canonical ticket ID |
| trello   | `HEXYBOT_TRELLO_KEY` and `HEXYBOT_TRELLO_READ` | Full card ID        |

For Linear OAuth set `oauth` to true in its entry. The It's a Plan adapter must
return a nonempty string revision, an eligible state ID and boolean true for
the private field. Use eight distinct fields and exclude closed work from
eligible states. Keep endpoint configuration under administrator control.

1. Select a source and enter the canonical ID. Leave approval blank. Check the
   ticket in its tracker and review the scope in the job summary.
2. Dispatch again with the same selection and the preview digest. This allows
   the configured model or team to receive the title and description. Ensure
   repository readers and model providers are trusted with this work.
3. HexyBot rechecks access, eligibility and revision before publication. A
   changed ticket needs a fresh preview. An unavailable tracker stops the run.
   A failed lookup never redirects work to another tracker.

External tickets require single-owner dispatch. Repositories requiring multiple
owners can use the GitHub issue approval flow. There is no polling or mirroring.
During migration, keep Linear enabled for existing work and choose It's a Plan
for new tickets. Choose one source for each task because approvals and retries
are independent across trackers. Remove the old entry and secrets after cutover.

### Verify Linear isolation

Set `project` in the Linear entry to an exact project UUID to narrow team
access further. Moving a ticket to another project, including no project,
blocks the read. The default requires a private team. To accept a team
visible to the whole workspace, explicitly set `"teamVisibility": "public"`
in the Linear entry. Visibility must match exactly, including on rechecks.
The GitHub repository must still be private. Review who can edit the ticket
and what the model may receive. The [local operator command](company-hosting.md#draft-from-one-linear-issue)
uses the same checks.

Before setting `teamVisibility` to `public`, upgrade every reader of that
configuration, including pinned Actions and gateways. Test both visibility
values with synthetic tickets. Older readers ignore the setting and can
still accept private tickets. Before rolling any reader back, disable
that Linear entry or isolate it from the older reader. Removing the
setting alone selects private teams.

To check a synthetic ticket using the authenticated Linear CLI, supply a
private JSON file with tenant (workspace UUID), scope (team UUID), project,
issue (ticket UUID) and states (allowed active state UUIDs). The title
must start with `[Synthetic HexyBot E2E]`. Run
`node scripts/linear-pilot.ts /private/scope.json`. It sends the connector's
GraphQL reads via `linear api`, checks revision stability and prints no
ticket content. It cannot update the ticket or test the deployed token.

For an active synthetic ticket on a workspace-visible team, append
`--expect-public-denial`. This requires a successful scoped read and a
rejected draft read. The probe then replays the same response in memory
with only visibility changed to private. A closed ticket, mismatched
project, disallowed state or failed request cannot prove the denial.
The replay does not verify live private access or change team settings.

## Serve fixed reads from an HTTP runtime

The portable MCP handler accepts an optional map of source IDs to read
callbacks from its authorizer. Each request gets a fresh authorization
decision. A source named `manual` appears as `hexybot_read_manual` and
takes an empty argument object. The host must enforce current repository
access, source selection, credential isolation and revocation. Return only
approved text of up to 8192 UTF-8 bytes. The default status and jobs
authorizers grant no source reads.

To use the result in Pi or ACP, configure that tool as a
[private MCP connection](knowledge.md#connect-an-mcp-tool) with fixed
arguments `{}` and enable delegation on that connection.
