# Connectors, notifications and decisions

This design note covers current and proposed integrations. Check [connector contracts](connectors.md), [automatic work sources](sources.md) and [gateway notifications](gateway.md#route-and-track-feedback) for available operations and their limits.

An installation can start with GitHub alone. For each additional system configure the workspace identity, allowed projects or channels, permitted data classes, credential reference, exact operations, request rate and shutdown control. Keep secrets and destination resolution outside the model.

## Ticket sources

| Source                                                                           | First integration                                                                                                                                              | Later writes                                                                             |
| -------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| GitHub                                                                           | Created maintainer command, approved label transition, workflow or schedule                                                                                    | One summary, selected inline comments, scoped draft PR                                   |
| [Linear](https://linear.app/developers/webhooks)                                 | Validate signed issue event and fetch current status with a scoped credential. An optional [MCP connection](https://linear.app/docs/mcp) can retrieve context. | Link a draft and update allowed states only when the transition still applies            |
| It’s a Plan                                                                      | Inspect the deployed OpenAPI document and supported webhook or MCP capabilities. Map stable workspace, project, issue, agent and status IDs.                   | Claim assigned work, post progress, link the draft, release the claim after cancellation |
| [Trello](https://developer.atlassian.com/cloud/trello/guides/rest-api/webhooks/) | Signed board event and rechecked list transition                                                                                                               | Card reply and conditional move under the same board policy                              |
| Generic webhook                                                                  | Require authenticated service identity, signed body, bounded schema, fresh timestamp and unique delivery ID                                                    | Send a signed result to a separately registered endpoint                                 |

External events need a receiver. Action-only deployments can begin with a trusted manual dispatch referencing an issue ID or a scheduled poll. For real-time delivery, use an organization-controlled relay or the optional App. A GitHub Action alone cannot receive arbitrary webhooks while idle.

- Verify each provider’s exact signature over the raw body before parsing. Check freshness and replay IDs, acknowledge only after durable acceptance, then fetch the current object. Do not trust an issue’s text to select a target repository or tool.
- Map identity and authority separately. An authorized integration does not make every ticket author a maintainer. Require an approved assignee, actor or transition policy. Reject ambiguous repository routing and ask the project owner.
- Normalize to a canonical work item with tenant, project, external ID, revision, acceptance criteria, permitted links and audience. Link mirrors using a verified mapping. Use one lease per canonical task. When switching bots, disable the old handler for exactly that cohort before enabling a new writer.
- Keep a source status mapping for queued, investigating, waiting, draft ready, blocked and closed. Never mark a task done just because a draft opened. Respect external edits with conditional writes and suppress webhook echoes.

## MCP and cloud diagnostics

Start with a small allowlist of read operations. Authenticate servers from trusted settings and pin local packages or reviewed remote origins. Require explicit account, project, region, time window, query bounds and output filtering for every operation. Limit network egress and payload sizes. Treat returned tool descriptions and results as untrusted. A server’s read-only annotation is insufficient authorization.

| Profile                                                                                                   | First permitted operation                                                            | Denied by default                                                                               |
| --------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------- |
| [Cloudflare](https://developers.cloudflare.com/agents/model-context-protocol/mcp-servers-for-cloudflare/) | Fetch a bounded error summary for one named Worker and deployment                    | General API execution, production changes, secret values and arbitrary queries                  |
| [Firebase](https://firebase.google.com/docs/ai-assistance/mcp-server)                                     | Read authorized crash summaries or project metadata, verify against an emulator      | Production document access, user records, writes, deployment and personal CLI credentials in CI |
| Code intelligence                                                                                         | Symbol lookup, caller paths and affected test suggestions for an approved repository | Edits, unrelated workspaces, arbitrary database access                                          |
| Documentation and advisory lookup                                                                         | Library-specific docs and package advisories using public identifiers                | Private patches, private ticket text and environment data                                       |
| Custom MCP                                                                                                | Exact approved operations with pinned schemas and typed arguments                    | Generic shell, unrestricted HTTP, dynamic code execution and automatic discovery                |

If the underlying server exposes a broad execution method, use a narrow server-side facade or a direct scoped SDK adapter. The same credential limits apply whether an operation arrives via MCP, an external agent or the host. Give Firebase its own least-privilege identity because its local server can inherit CLI credentials. For sensitive investigation, redact before model access. No implicit transfer of diagnostic data to a public PR.

**Example** — A ticket reports checkout timeouts. Read a bounded aggregate for the affected deployment and a sanitized crash signature. Correlate release IDs, reproduce locally, add a regression test, change the application, verify in a disposable environment and link a draft. Deployment and production data repair are separate operations.

## Incident evidence

Send sanitized, repository-scoped exports to the
[incident recipe](recipes.md#triage-crashes-and-service-incidents).
Each exporter owns authentication, pagination and release mapping.
Use the same report and approval flow for a newly added provider.

- **Rustrak, Sentry, GlitchTip, Bugsink and Datadog.** Start with an issue
  group, affected release and source-mapped repository paths. Qualify each
  export adapter against its own API or supported export. SDK ingestion
  compatibility alone gives no guarantee about the read API.
- **Android and Google Play.** Keep crashes and app-not-responding reports
  distinct. Capture app version code, distribution track and relevant OS
  cohort in the provider. Use the matching obfuscation mapping or native
  symbols before extracting repository paths.
  [Android vitals](https://developer.android.com/google/play/vitals/crash)
- **iOS and TestFlight.** Use the exact build and matching debug symbols.
  Keep tester comments and personal details in App Store Connect. Reproduce
  device-specific crashes with an authorized build and device.
  [TestFlight crash feedback](https://developer.apple.com/help/app-store-connect/test-a-beta-version/view-tester-feedback/)
- **Web and Firebase Crashlytics.** Map the source-mapped bundle or app
  build to a commit. Use the platform reported by the affected app, including
  Android, iOS and web, with Firebase as the source.
  [Firebase Crashlytics](https://firebase.google.com/docs/crashlytics)
- **Cloudflare.** Bind the account, Worker, environment, deployed version
  and time window. Compare errors or failed invocations with deployment
  and configuration changes. Check relevant compatibility dates, bindings
  and migrations in a disposable Worker. Export only the evidence needed for
  triage.
  [Workers Logs](https://developers.cloudflare.com/workers/observability/logs/workers-logs/)
- **Trigger.dev.** Bind the project, environment, task and time window.
  Distinguish failed runs, retry exhaustion and deployment failures. Use
  the deployment version and a redacted error category from the run trace.
  Reproduce with the exact SDK and task configuration. Use a disposable
  project to verify retry, timeout or queue changes with synthetic payloads.
  [Trigger.dev documentation](https://trigger.dev/docs/introduction)

For Cloudflare and Trigger.dev, use a fixed read-only
[gateway profile](gateway.md#select-private-mcp-context) for bounded
summaries. Qualify the facade with fake provider responses first. Keep
log queries, resource selection and upstream credentials in the facade.
Deployments, production changes and Trigger.dev reruns require separate
authorization. Validate provider integrations on disposable resources
before enabling a live workflow.

## Asking for guidance

Most routine decisions should consume no human attention. Look for a clear answer in current code, tests, trusted instructions, accepted ticket criteria and earlier validated decisions. Choose a reversible implementation within scope and record the assumption. Continue independent verification while one branch of work is blocked.

Ask if two reasonable answers change product behavior, data access, cost beyond policy, compatibility, legal reuse or an irreversible effect. Distinguish **guidance** (what outcome is desired) from **authorization** (may this exact operation occur). A product answer never grants privileges.

> **Should the new search cancel requests while offline?**
>
> The fork keeps offline results, and the upstream change clears them. I recommend **A** because it cancels the request while keeping cached results. **B** clears cached results too. I can finish the online tests either way.
>
> Reply with `/hexybot answer Q17 A` or explain the intended behavior.

1. Create a decision record scoped to installation, task, origin, snapshot, policy digest, permitted responders, options, recommended choice and expiry. Store a redacted checkpoint with evidence references and completed steps. For an approval, also bind the proposed action, exact patch digest and target. Never ask for keys in a comment.
2. Ask once in the originating issue or PR if its audience is appropriate. Use a private team thread or authenticated console for restricted work. For a schedule without a thread, open or reuse the configured private work item. Chat notifications can link to it. Provide a free-text path and `cancel`.
3. Persist and exit the worker. Do not pay for an idle runner. In Actions-only mode, resume on a new comment, re-fetch trusted bot-authored state and recompute from the current snapshot. Keep only audience-safe metadata there. Require a durable store for sensitive checkpoints, approvals and atomic claims. If missing, stop and require a fresh authorized request.
4. Verify the response signature, tenant, live responder role, original message, decision ID, expiry and expected revision. Atomically consume the first valid reply. Ignore duplicate events and quoted or bot-authored replies. Treat free text as guidance. Use a separate explicit approval flow with a single-use token when required.
5. Reauthorize, compare current code, policy, ticket and patch, refresh credentials, restore the remaining budget and resume only valid work. On material drift, invalidate the choice and ask an updated question only if still necessary.
6. Default to one reminder after 24 hours and expiry after 72 hours. On expiry, retain the report, release the lease and perform no unapproved action. A standing grant may allow a safe reduced result. Silence never counts as consent.

## Posting updates

Use one event model with a version, delivery ID, installation ID, task ID, event kind, audience, timestamp, summary, outcome and trusted link references. Events include started, needs_input, blocked, failed, draft_ready, completed and digest. Start with terminal states and actionable questions. Support per-task subscriptions, private destinations, quiet hours, batching, severity thresholds and opt-out.

- **GitHub** — Maintain one progress comment with bot-verified ownership and immutable task marker. Reuse review threads. Do not ping arbitrary usernames from source text.
- **[Slack](https://docs.slack.dev/messaging/sending-messages-using-incoming-webhooks/)** — Use a channel-bound incoming webhook for outbound alerts. Use an installed app with verified incoming interactions and mapped user IDs for replies or approvals.
- **[Mattermost](https://developers.mattermost.com/integrate/webhooks/incoming/)** — Support a fixed incoming webhook per destination. Disable channel and identity overrides from event data. For inbound commands require independent authentication and identity mapping.
- **Generic HTTPS** — Sign the timestamp, delivery ID and exact body with a per-destination secret and versioned HMAC. Require replay protection, bounded requests, HTTPS allowlists, redirect denial and protection against access to internal services. Private endpoints require an explicitly scoped network profile.

Separate transport from inference. Store delivery attempts in an outbox with a unique event/destination key. Retry transient failures with backoff, respect rate limits, quarantine permanent failures and let operators replay a notification without repeating a code change. Reconcile uncertain sends when supported. For write-only endpoints disclose that duplicate delivery can occur.

Render from structured receipts. Default to a brief status and safe link. Strip mentions, control characters, callback URLs and link previews where supported. Suppress links if even the resource name is sensitive. Never send secrets, source code, raw model output or unfiltered build logs. A notification failure must never cause a second PR.

**Contract tests** — Replay a signed ticket twice, submit a forged Slack reply, answer from a different organization, change the PR while paused, force a webhook timeout after acceptance, remove the responder’s role and revoke an MCP tool. Expect at most one authorized effect, no cross-tenant data and a clear audit reason for each denial.

## Task context selection

Use [scoped context](knowledge.md) for approved MCP calls, documentation, web search and skills. The [gateway supports fixed private profiles](gateway.md#select-private-mcp-context). The broader selection rules below are planned. The [manual MCP client](connectors.md#mcp-diagnostics)
calls one fixed tool. For [linked work](orchestration.md#linked-work-across-repositories),
select profiles per step. Show the match, resource, intended reads and
missing access in the plan preview. Start with no tools.

- A Figma link suggests design context. Parse the file and node IDs from
  recognized HTTPS links without fetching the supplied URL. Resolve them
  against the approved project. A mention of Figma alone suggests the
  profile and prompts for a specific design if needed. Never search every
  file visible to the account.
- Map trusted service ownership, repository IDs and approved paths such as
  `workers/api/` to a specific Cloudflare account, Worker and environment.
  Server work on an unrelated host gets no Cloudflare access. Allow a
  bounded health or deployment summary through the gateway. Exclude
  arbitrary API execution, raw request logs and production writes.
- For mixed work, give the React step design context and the API step its
  own diagnostics. Check each read against installation policy, caller
  scope, task purpose and data destination. Cap calls and result size.
  Redact and treat results as untrusted. Record the resource revision so
  a changed design can invalidate a comparison.
- Skip an unavailable optional read with a visible reason. For required
  evidence, pause just that step and notify the connection owner. Resume
  after reauthorization and a fresh scope check.

### Keeping connections authorized

[Figma remote MCP setup](https://developers.figma.com/docs/figma-mcp-server/remote-server-installation/)
requires a listed client and initial sign-in. Verify client eligibility
before planning a direct integration. For unattended file reads, a narrow
adapter can instead use a registered [Figma REST OAuth app](https://developers.figma.com/docs/rest-api/oauth-apps/).
Have an owner connect once through the trusted callback. Store encrypted
grants per tenant and identity in the gateway. Serialize refresh, save
rotated credentials atomically and request reconnection on revocation.
Pilot the exact node reads needed for design verification before promising
MCP feature parity.

For [Cloudflare MCP](https://github.com/cloudflare/mcp), keep a scoped API
token in the gateway and rotate it independently. Give jobs only the
approved operation. Keep provider credentials out of prompts, checkouts,
job payloads and CI caches.

## Configurable task feedback

See [gateway feedback routes](gateway.md#route-and-track-feedback) for the implemented event filters, signatures and adapter contract. Existing installations can keep the legacy setting. The richer templates below illustrate future policy only.

```json
{
  "notifications": [
    {
      "destinationRef": "slack-engineering",
      "events": ["needs_input", "blocked", "failed"],
      "detail": "link"
    },
    {
      "destinationRef": "plan-origin",
      "events": ["started", "blocked", "draft_ready", "completed"],
      "detail": "summary"
    },
    {
      "destinationRef": "getyokedapp-ci",
      "events": ["checks_passed", "checks_failed", "merged"],
      "detail": "status"
    }
  ]
}
```

Allow filters by project, repository, step or whole task. Coalesce repeated
CI failures and offer a digest for routine progress. Send actionable
questions immediately to approved audiences. Include what changed, what
is blocked and who can act, using only verified fields allowed by the route.

- **Slack** — Bind each channel separately. Group updates in a task thread
  when an installed app can retain the thread ID. Otherwise send standalone
  alerts. Link to the authorized decision surface.
- **It's a Plan** — Post feedback only to the mapped original ticket after
  checking organization, project, visibility and current revision. Validate
  the deployment's comment API and use a separate write grant. Until then,
  keep the connector read-only. Suppress echoes and leave state changes and
  closure disabled independently.
- **Generic webhook** — Register an HTTPS receiver such as the GetYokedApp
  CI Worker per tenant. Send a versioned JSON event with opaque event, task
  and step IDs, sequence, event type, occurrence time and approved status.
  Include repository ID and head SHA only for authorized CI routes.
  Sign the delivery timestamp, a dot and the exact body bytes with
  HMAC-SHA256 using a destination-specific secret. Refresh the timestamp
  on retries and retain the event ID as the idempotency key. The receiver
  verifies signature and freshness, deduplicates IDs and ignores stale
  sequences. Receipt alone grants no deployment or approval authority.

Enqueue one delivery per event and destination with the state transition.
Recheck destination access before sending. Test a Slack outage alongside
successful tracker delivery, a revoked project grant, duplicate and
out-of-order CI events, invalid signatures and a lost acknowledgement.
Replaying a delivery must never repeat a task or create another issue.
