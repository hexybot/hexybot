# Automatic work sources

This experimental Node 24 worker runs once per repository and installation.
Use a dedicated policy, account, working directory, database and service per
client. Keep all credentials and local settings outside the checkout. Never
load policy from a PR. GitHub still hosts the code and PRs.

In this repository the issue intake, issue triage and manual GitHub issue draft
jobs now require the Actions variable `HEXYBOT_GITHUB_ISSUES=true` in addition
to their existing conditions. Leave it unset or false to ignore issues.
PR review remains independent. For the separate [App gateway](gateway.md)
set `githubIssues` to false to ignore issues and issue comments, including
owner commands. Existing gateway policies default to true. Copied example
workflows retain their own opt-ins.

## Start with discovery

Copy [the example](../examples/sources.json) outside the repository. Set the
exact repository name and numeric ID. Remove unused sources. Supply
`HEXYBOT_SOURCE_READ` with metadata, contents and PR read access, Actions and
checks read access for CI, and separate product permissions for enabled
security alerts. Use scoped read credentials for trackers. The example has
no draft scopes, notification destination or tracker writers.

After a [frozen install](review.md#build-once), run from a trusted checkout.

```sh
node scripts/sources.ts /srv/hexy/sources.json /srv/hexy/sources.sqlite
node scripts/sources.ts /srv/hexy/sources.json /srv/hexy/sources.sqlite --serve
```

The service reconciles immediately and every 15 minutes. Put a rate-limited
HTTPS proxy in front of loopback port 8485 for optional POST wakeups.
Use separate random signing keys of at least 32 characters. Linear uses
`/linear` and `HEXYBOT_LINEAR_SIGNING`. It's a Plan uses project webhooks at
`/itsaplan` and `HEXYBOT_ITSAPLAN_SIGNING`. A QA bridge can POST to `/qa`
with `HEXYBOT_QA_SIGNING` and an `X-Hexybot-Signature` header in the same
format as Plan, `t=SECONDS,v1=HEX` for HMAC-SHA256 over `SECONDS.RAW_BODY`.
The worker checks freshness within one minute and suppresses replay.
A wakeup only requests a fresh read. No event can select paths or tools.

## Connect projects

Use one named tracker entry per project, including multiple entries for the
same team. Use stable names. Each entry names a read token environment
variable. Only connect projects where everyone who can apply the trigger
is trusted to authorize model access and scoped drafts. Keep customer intake
in a separate triage queue. Polling does not authenticate the last editor.

- Linear needs organization, team (`scope`), project, state and label IDs.
  The default team visibility is private. Set `teamVisibility` to `public`
  explicitly for a workspace-visible team. Use `oauth: true` for bearer tokens.
- It's a Plan uses the HTTPS API base, project key as `tenant`, numeric
  project ID, column ID and label IDs as strings. Bind credentials to the
  deployment. Archived and shared tickets are excluded.
- A trusted QA bridge uses `kind: qa` and an HTTPS collection endpoint.
  Return an object with matching `tenant`, `project`, `complete: true` and
  `items`. Each item has `id`, `title`, nullable `description`, `updatedAt`,
  `private: true`, `state`, a string array of `labels`, and nullable
  `assignee` and `delegate` IDs. Deduplicate mirrored tickets upstream.

Require the configured ready state and trigger label. An optional `agent`
ID accepts assignment or delegation in place of the trigger label.
`readyOnly: true` allows the ready state alone. The ignore label always wins.
An optional `route` label selects a repository. For public drafts require a
distinct `publicLabel` for disclosure approval. Use mutually exclusive routes.
A change or reassignment stops stale work before publication. Configure
`writeEnv` for an optional QA comment or a QA bridge POST to `/status`.
The worker leaves ticket states and final QA acceptance to the team.

## Authorize a bounded draft

Add an entry to `drafts` keyed by tracker name or maintenance source.
Use existing editable files, a locally available immutable image containing
dependencies, and a trusted offline check. An optional `regression` argument
array must demonstrate a regression before a fix and pass afterward.
Use the [draft sandbox](drafts.md) on an isolated Linux host.

```json
{
  "drafts": {
    "engineering": {
      "paths": ["src/math.ts", "test/math.test.ts"],
      "image": "local/verify@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      "check": ["node", "--test"]
    }
  }
}
```

Provide `HEXYBOT_SOURCE_WRITE` with repository contents and PR write access,
and `HEXYBOT_MODEL_KEY` for `provider` and optional `model` (default Command
Code). Use a GitHub App token with appropriate refresh for PR workflows.
The worker processes at most one draft per pass. SQLite retains task hashes,
attempts, verification receipts and PR links. The default budget is six
attempts per UTC day and three per task. Keep the database across restarts.
Investigate a blocked or uncertain write before manual recovery. A published
ticket will not automatically open a second draft after edits.

## Maintenance

- `ci` waits 12 hours by default after a failed default-branch push on the
  current head. A newer run supersedes the failure. Recent PR activity delays
  repair for two hours. This is an activity heuristic. Set `hours` to adjust
  the failure age. Optional `pullOwners` lists trusted numeric PR author IDs
  for same-repo non-draft PR checks. Use the `pullCi` draft scope for those.
- `updates` checks Dependabot and Renovate PRs. A failing mergeable update
  can receive a separate repair PR targeting the update branch. CI and
  update repairs require the trusted baseline check to exit 42 for the
  expected defect, then pass on the candidate. Conflicts and stalled merges
  need review. The existing Dependabot patch merge policy remains separate.
- `dependencies` and `scanning` can draft from limited advisory or rule
  metadata in private repositories. Public repositories require private
  review. `secrets` requests hidden values and only emits incident metadata.
  Set `notifyEnv` to the name of a private HTTPS webhook URL variable for
  escalation. Keep native alerts on. Owners verify rotation and revocation.
  This worker never dismisses alerts, rotates credentials or merges PRs.

Treat incomplete feeds as unavailable. Each GitHub list must fit one page
of 100, each tracker list at most 50, and each connector response 256 KiB.
One unavailable feed does not authorize fallback to another.

## Route verification to different machines

Keep runner selection, device images and commands in each client's GitHub
workflows. Add a `verification` list to installation policy. Use numeric
workflow IDs and exact job names. These example IDs are synthetic.

```json
{
  "verification": [
    {
      "workflow": 123,
      "paths": ["ios/**", "src/**", "package.json"],
      "jobs": ["Simulator tests"]
    },
    {
      "workflow": 456,
      "paths": ["android/**", "src/**", "package.json"],
      "jobs": ["Emulator tests"],
      "dispatch": { "inputs": { "suite": "smoke" } }
    }
  ]
}
```

All matching workflows must pass, including matches on old filenames.
Use `**` for a universal check. With no match the draft waits for mapping.
By default observe PR runs for the exact PR, head and base. A green workflow
with a skipped or missing required job fails verification.

Optional dispatch uses a separate `HEXYBOT_ACTIONS_WRITE` token and a reviewed
default-branch `workflow_dispatch` workflow that accepts `candidate_sha`.
The workflow must check out that exact SHA, verify it and run the named
jobs without production credentials. Use read-only permissions, disposable
runners and disabled checkout credential persistence. Never dispatch a release
or signing workflow. The worker pins the returned run ID and checks the
default-branch revision. A lost response blocks retries pending investigation.
A dispatch receipt alone cannot prove what the workflow tested.

Verification follows draft publication while the source stays eligible.
It gates the QA comment. Configure GitHub required checks separately to
enforce merge protection. Without verification rules the local sandbox
result alone permits the QA comment. Live device execution, automated
tracker state transitions and cross-provider task linking remain pilot work.
