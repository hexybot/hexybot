# Automatic work sources

This experimental Node 24 worker runs once per repository and installation.
Use a dedicated policy, account, working directory, database and service per
client. Keep all credentials and local settings outside the checkout. Never
load policy from a PR. GitHub still hosts the code and PRs. Set a stable
`installation` identifier per client before the first run. After a successful
identity read the database binds to this identifier and exact repository.
On upgrade, verify the existing database belongs to that installation first.

In this repository the issue intake, issue triage and manual GitHub issue draft
jobs now require the Actions variable `HEXYBOT_GITHUB_ISSUES=true` in addition
to their existing conditions. Leave it unset or false to ignore issues.
PR review remains independent. For the separate [App gateway](gateway.md)
set `githubIssues` to false to ignore issues and issue comments, including
owner commands. Existing gateway policies default to true. Copied example
workflows retain their own opt-ins.

## Start with discovery

From a target Git checkout run the trusted installation's
`node /srv/hexy/scripts/discover.ts package.json src/main.ts` with your
chosen build paths. Omit the paths for a full-tree check only. It reads
committed metadata and workflow YAML without executing project scripts.
The local JSON inventory lists events, runner labels, job IDs, candidate
inputs and possible sensitive settings. Dynamic labels require review.
A null workflow entry means inspection failed. Verify displayed job names,
permissions, workflow IDs and exact test commands before configuring suites.
Keep inventories private. Discovery never grants execution authority.
To look up active workflow IDs, insert `--github owner/repository 12345`
before the build paths and supply `HEXYBOT_SOURCE_READ`. The numeric ID
must match the repository. Only paths whose committed workflow file matches
the default branch blob receive an ID. Other project files may differ.

The `context` section lists paths to committed repository guidance, CI
definitions and common stack markers. Guidance includes scoped Copilot
instructions under `.github/instructions/`. Web markers include
`index.html` and common build and browser test configurations. Each group
reports its total match count and displays up to 24 paths. A repository can
match several stacks.
These are filename signals for review. The inventory does not read the
contents of listed docs or manifests. The detailed `workflows` section
inspects GitHub Actions YAML. Other CI definitions, including Buildkite
pipelines, appear as paths for manual review.

### Review a repository before authorizing edits

1. Read the root README and contributor guidance, then the instructions,
   architecture notes and runbooks nearest the affected paths at the
   approved revision. Check ownership and resolve contradictory or stale
   guidance with the maintainer. Keep model context to explicitly selected
   documents and code.
2. Follow the existing CI definitions into their local scripts and reusable
   workflows. Check which events and paths trigger each job, the runner and
   working directory, its required status and whether it can deploy or uses
   credentials. A listed workflow or matching filename grants no authority.
3. Record the exact target paths, the relevant checks and the handoff before
   approval. Reuse [path-specific checks](gateway.md#path-specific-instructions-and-checks)
   for each affected area. When the required verification cannot run in the
   [offline verifier](drafts.md#patch-and-verification), document the coverage
   gap and keep the task advisory unless a reviewed verification path exists.

The following are proposed qualification cases for disposable repositories.
Each should prove a relevant regression fails verification, a corrected
candidate passes and publication follows the configured approval.

| Task                    | Evidence to look for                                                                    | Verification to qualify                                                                                                                                                                                                       |
| ----------------------- | --------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Infrastructure          | Modules, environment boundaries, deployment workflows and runbooks                      | Offline formatting and validation with pinned tools or synthetic fixtures. Hand cloud-backed plans and apply to the repository's owner-controlled process. Keep state, saved plans and secret variables outside draft inputs. |
| Website                 | Build manifests, route and UI conventions, browser tests and preview workflows          | Build and test with pinned dependencies. Use [browser checks](campaigns.md#browser-and-screenshot-checks) for changed user flows where supported.                                                                             |
| Backend, CLI or library | Package or workspace boundaries, test conventions and runtime versions                  | Run focused unit and integration checks with local fixtures and fake services. Route externally dependent or platform-specific checks through reviewed CI.                                                                    |
| Mobile or native system | Platform manifests, toolchain files, simulator or device suites and runner requirements | Run portable checks offline and qualify platform-specific suites on the repository’s reviewed runners.                                                                                                                        |
| Multi-stack repository  | Component boundaries and shared dependencies                                            | Cover every touched area and the contract between components. Report any required check whose result is unavailable.                                                                                                          |

Draft creation currently limits which file types can be added. In particular,
new Terraform, YAML and HTML files are outside the current
[creation allowlist](drafts.md#owner-approved-exceptions). Drafts reject edits
to GitHub Actions workflows. Review targets for other CI systems when setting
the draft allowlist. Discovering a stack does not qualify it for automated
drafting.

## Configure the worker

Copy [the example](../examples/sources.json) outside the repository. Set the
exact repository name and numeric ID. Remove unused sources. Supply
`HEXYBOT_SOURCE_READ` with metadata, contents and PR read access, Actions and
checks read access for CI, and separate product permissions for enabled
security alerts. Use scoped read credentials for trackers. The example has
no draft scopes, notification destination or tracker writers.

After a [frozen install](review.md#build-once), run from a trusted checkout.

```sh
node scripts/sources.ts /srv/hexy/sources.json :memory: --observe
node scripts/sources.ts /srv/hexy/sources.json /srv/hexy/sources.sqlite
node scripts/sources.ts /srv/hexy/sources.json /srv/hexy/sources.sqlite --serve
```

The one-shot `--observe` flag forces observation and uses temporary state
regardless of the supplied database path. It cannot see existing holds.
For shadowing with history use the persistent observation policy below.
The service reconciles immediately and every 15 minutes. Put a rate-limited
HTTPS proxy in front of loopback port 8485 for optional POST wakeups.
Set `HEXYBOT_SOURCE_PORT` to a distinct port from 1024 to 65535 per service.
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
  deployment. Plan REST requests send the key in `x-api-key`. Archived and
  shared tickets are excluded.
- A trusted QA bridge uses `kind: qa` and an HTTPS collection endpoint.
  Return an object with matching `tenant`, `project`, `complete: true` and
  `items`. Each item has `id`, `title`, nullable `description`, `updatedAt`,
  `private: true`, `state`, a string array of `labels`, and nullable
  `assignee` and `delegate` IDs. Deduplicate mirrored tickets upstream.

Use separate label IDs for the trigger, ignore, repository routes and public
disclosure approval. Check existing configurations before upgrading.
Conflicting IDs make the source unavailable. See the [label and status
guide](communication.md#choose-labels-and-states).

Require the configured ready state and trigger label. An optional `agent`
ID accepts assignment or delegation in place of the trigger label.
`readyOnly: true` allows the ready state alone. The ignore label always wins.
An optional `route` label selects a repository. For public drafts require a
distinct `publicLabel` for disclosure approval. When repositories share a
tracker, set `routes` to the same list of all repository label IDs on every
binding. Set `route` to the one ID for this repository. For example, use
`"route": "web", "routes": ["web", "mobile"]` for the web binding.
Tickets with multiple listed routes are skipped even when delegated.
A change or reassignment stops stale work before publication. Configure
`writeEnv` for an optional QA comment or a QA bridge POST to `/status`.
Ticket states stay unchanged by default. A verified handoff can move a
Linear or Plan ticket to a configured in-progress QA state. Final acceptance
stays with the team.

## Keep progress in one comment

For Linear and It's a Plan, add `"statusComment": true` and a `writeEnv`
variable name to the tracker binding. Use a dedicated account with access
to read the project and create and edit its own comments. Keep the same
worker database and source name across restarts. Observation mode makes
no posts.

After the worker accepts a draft, it creates one comment. It edits that
comment on retries, a blocked draft, publication and subsequent verification
changes. A passing local check alone leaves QA pending. Verification suites
can report waiting, failed, passed, merged or closed while the ticket remains
eligible. A verified `qaState` handoff can accompany the comment and ends
tracking once the ticket leaves intake. Without `statusComment` the default
remains a single final report or a configured state change.

The [handoff](communication.md#read-a-handoff) names the next person to act
and links the PR when available. A retry shows its attempt and limit.
If verification becomes unavailable while the revision, eligibility and
ownership still match, the worker tries to replace stale progress with
**Verification blocked**. If those checks also fail, inspect the worker
summary and GitHub directly. A previous comment can be stale.

With both `statusComment` and `qaState`, the worker must confirm the handoff
comment before moving the ticket. A failed edit leaves it eligible for a
later poll. If an edit loses its acknowledgement, the next poll reconfirms
the current text even when it matches an earlier update. A failed move can
leave a correct QA note in the intake column.
Check `report-failed` and the actual ticket before intervening.

No ticket text, model output, logs or mentions are copied. The tracker may
still send notifications for edits. Identical messages are skipped. With
this option, timestamps alone do not invalidate work. Changes to content,
labels, routing, state and assignment still trigger eligibility checks.

If the first comment loses its acknowledgement, the private summary shows
`status-unconfirmed` with reason `missing-comment-receipt`. Once checks pass,
`qa-held-missing-comment-receipt` means the configured QA move is waiting
for operator intervention. Polling alone cannot lift this hold.

Pause the worker and check the ticket and provider records. Reconcile the
`source_comments` entry only with a verified receipt for the worker's own
comment on that ticket. If you cannot verify it, keep the reservation and
arrange a manual handoff with the ticket owner. Never guess from comment
text, delete the reservation or rerun the draft to force a new post.
After reconciliation, the next eligible poll rechecks verification and
updates the original comment before moving the ticket. Reporting never
grants permission to publish or merge.

## Authorize a bounded draft

Add an entry to `drafts` keyed by tracker name or maintenance source.
Use existing editable files, a locally available immutable image containing
dependencies, and a trusted offline check. An optional `regression` argument
array must demonstrate a regression before a fix and pass afterward.
On a managed follow-up the same command must pass on both the published
head and the new candidate. A CI repair still has to reproduce the new
failure in its primary check. A repair that reaches baseline verification
and fails before publication may try again once on the same head, subject
to authorization and budget. Look for `repair-retryable`. A second failure
holds that head. An interrupted process or an uncertain write retains the
reservation for inspection.

With Linear label actor checks, a history spanning multiple pages yields
`history-incomplete` for that issue. The worker preserves its ownership
and skips cancellation while processing other tickets. A fresh authorization
still requires complete history.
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

For a tracker scope with one editable file, set `"requireTarget": true` to
require a single line such as `Target: src/math.ts` in the ticket. Missing,
ambiguous or mismatched targets leave the draft pending. The policy fixes
the allowed path before intake. The ticket cannot expand it.

To approve a single Linear ticket outside projects, configure a dedicated
source with `"project": "unprojected"` and `"issue"` set to its immutable UUID.
Give it a narrowly scoped draft policy. The normal team, state, label, route
and ownership checks apply. Moving the issue into a project blocks this
route, including automated closure. Do not bind a ticket to multiple sources.

Provide `HEXYBOT_SOURCE_WRITE` with repository contents and PR write access,
and `HEXYBOT_MODEL_KEY` for `provider` and optional `model` (default Command
Code). Use a GitHub App token with appropriate refresh for PR workflows.
For Codex subscription drafts set `provider` to `codex` and optionally set
`model`. Supply `HEXYBOT_SOURCE_CODEX_ACCOUNT` with the name of an encrypted
local [Codex login](codex.md) and `HEXYBOT_CODEX_SECRET` with its encryption key
instead of a model API key. The operator selects the account through the
worker environment. Use separate worker environments and accounts for
unrelated tenants. Gateway repository logins are separate. The source worker
honors `HEXYBOT_CODEX_REASONING_EFFORT` and the Codex provider proxy settings.
Missing credentials block drafting without falling back to another provider.

The worker processes at most one draft per pass. SQLite retains task hashes,
attempts, verification receipts and PR links. The default budget is six
attempts per UTC day and three per task. Set `dailyLimit` to an integer from
1 to 100 or to `"unlimited"` to remove the daily cap on drafts and repairs.
Unlimited mode still counts attempts, so restoring a numeric cap accounts
for work already done that UTC day. Per-task attempts, repair rounds and
one draft per pass still apply. Keep the database across restarts.
A worker summary with action `blocked` and reason `repeated-candidate` means
a revision reproduced a tree rejected earlier in the same run.
Investigate a blocked or uncertain write before manual recovery. A published
ticket will not automatically open a second draft after edits.

## Coordinate tracker drafts

The experimental worker checks ownership by default for configured tracker
drafts. This changes existing installations. New triggers wait 15 minutes
and the GitHub read token must list branches and open PRs. A one-shot run
only records the next check. Use `--serve` or schedule repeated runs with the
same private SQLite database. The App gateway, standalone Actions, PR reviews
and maintenance jobs have separate policies.

Start with a disposable tracker project and a policy like this. Keep the
normal draft scope configured. Omit maintenance sources during a read-only
pilot because observation mode applies only to tracker drafts.

```json
{
  "coordination": {
    "mode": "observe",
    "graceMinutes": 15,
    "idleHours": 24,
    "tickets": {
      "engineering": {
        "issue-id": { "alias": "DEMO-42", "pull": 18 }
      }
    }
  }
}
```

Observation records decisions locally, including `would-draft`, and skips
all drafting, sandbox probes, workflow dispatch and notifications, including
maintenance writes. Set top-level `paused` to true to skip provider reads too.
Compare predicted holds with owner decisions before switching to `enforce`
(the default). Grace accepts 0–1440 minutes and idle time accepts 1–720 hours.
The 15-minute poll cadence still applies. Signed wakeups and manual runs
request an early read. Use observation mode again to suspend tracker writes
without discarding holds. Keep source names and installation databases stable.

### Recognize work in progress

- Use the immutable tracker ID under the source name. Branch matching uses
  Linear's identifier, the Plan tenant and issue number joined by a hyphen,
  or the QA item ID. A trusted `alias` replaces that key. Match whole keys,
  ignoring case. Keep keys distinct across projects sharing a repository.
- A same-repository open PR with the key in its head branch, including a
  draft, puts the ticket on hold. An unmerged branch with that key needs
  overlapping editable paths, including renames. PR titles and fork branch
  names alone can delay a ticket for one interval. Unrelated pushes and
  commit messages do not trigger a hold.
- Link other work explicitly with a repository PR number in `pull`, an exact
  local branch name in `branch`, or an operator-managed worker ID in `claim`.
  Remove a claim when its worker releases it. There is no universal tracker
  link feed. Unlinked local edits and short-lived branches can go unseen.
- Reassignment blocks work. The configured ignore label or `stop: true`
  stops tracking. Removing only the trigger can leave other eligibility
  rules active. Retagging cannot clear a confirmed hold.
- Missing or truncated reads block drafting. The scheduled worker backs off
  up to a day. Keep branch and open PR lists within 1,000 each, tracked PRs
  within 20 per ticket and branch comparisons below 300 files. Unexpected
  changes to a bot branch require manual inspection. This includes existing
  branches without a recorded commit on upgrade. Never delete the database
  to clear a hold.

### Wait for another ticket editing the same file

Tracker workers sharing one installation database reserve exact editable paths
when starting a new draft. A second ticket reports `waiting-paths` with
`draft-running` and spends no attempt or daily budget. The next poll can
claim the files when the first attempt finishes or its 30-minute lease expires.
Use the same worker version across the installation.

For other open same-repository PRs targeting the default branch with a
`hexybot/draft-` prefix and 32 lowercase hexadecimal digits, a new draft
also checks changed files, including previous names. Overlap reports
`draft-overlap` and clears automatically on a fresh scan. More than 20
such comparisons in one scan or an incomplete comparison blocks drafting.
Existing ticket holds still need their normal handoff.

This coordinates initial tracker drafts. Separate databases, repairs, manual
edits and changes between the last read and publication can still race.
Keep branch protection and independent verification enabled.

### Respond to a hold

Private JSON summaries include the source, ticket, action, reason and next
check in Unix milliseconds when scheduled. A hold does not reserve a model
call. During generation, the worker rechecks ownership every 30 seconds and
requests cancellation on takeover. A call already started still counts. A remote request in flight may
finish. Inspect the existing branch and PR before recovery.

1. Leave `watching` alone to keep checking. After a day without a change
   the worker emits `needs-owner` once and checks daily. A closed unmerged
   PR or released claim can prompt immediately. An optional
   `coordination.notifyEnv` names an environment variable containing a
   private HTTPS webhook URL. It receives identifiers, reason and choices.
   A lost acknowledgement yields `owner-notification-uncertain`. Check
   delivery manually. No inbound webhook can approve work.
2. For a merged fix on the default branch or a changed target,
   a configured `regression` command can establish `resolved` on the current
   target in the offline sandbox. Exit 42 means the regression remains.
   Other errors block the check. Use a probe specific to the accepted goal.
   A merge alone cannot prove success. HexyBot leaves ticket closure to QA.
3. To take over, review the current heads, target and permitted files.
   Narrow the draft scope first if needed. Run once to obtain the current
   `handoff` digest. A maintainer with access to the trusted policy can copy
   it into the ticket entry alongside existing fields. The same mechanism
   can waive initial grace. A new ticket revision, changed scope, competing
   head or target invalidates the decision. Remove obsolete grants.
   A handoff permits a separate scoped draft and cannot overwrite another
   branch or bypass normal authorization.

## Maintenance

- `ci` waits 12 hours by default after a failed default-branch push on the
  current head. A newer run supersedes the failure. Recent PR activity on the same head and base delays
  repair for two hours. This is an activity heuristic. Set `hours` to adjust
  the failure age. To limit CI intake to specific test workflows, set
  `"ciWorkflows": [{"workflow": 123, "events": ["push", "schedule"]}]`.
  This replaces the default push selection. Add `workflow_dispatch` only
  for trusted manual test suites. Never include deployment, release or
  candidate-dispatch workflows. A later selected run or rerun supersedes
  the older failure on the same head. Optional `pullOwners` lists trusted numeric PR author IDs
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
  escalation. With a destination configured, security and dependency
  update tasks without a draft scope also request private review.
  Set top-level `reminderHours` (1–720) to repeat notifications for open
  security alerts and unresolved update PRs after that many hours since
  successful delivery. Each reminder has a new idempotency key. Without this
  setting the worker sends once per revision. Keep native alerts on.
  Owners verify rotation and revocation.
  Maintenance never dismisses alerts, rotates credentials or merges PRs.

Treat incomplete feeds as unavailable. GitHub lists allow ten pages of 100.
Linear allows ten pages of 50 per binding, with at most 50 labels per issue.
Plan allows 250 issues in a column and QA feeds allow 50 items. Keep tracker
responses within 256 KiB.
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
      "jobs": ["Simulator tests"],
      "evidence": true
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

Enable `evidence` to include links to completed, matched Actions attempts
in the verification summary and in any configured tracker status comment
or feed report. If you use `qaState`, enable `statusComment` to include the
links on the ticket. A state-only handoff leaves the links in the verification
summary. Keep workflow artifacts scoped to their intended audience and
retention period. See the [simulator QA pilot](simulator-qa.md) for an example.

For UI checks, a reviewed dispatch workflow can upload a single private
Actions artifact named `hexybot-evidence-<candidate_sha>-<run_attempt>`.
Set both `capture` and `evidence` to true on that suite. Capture only relevant
screens with synthetic data and short retention. On success HexyBot adds a
GitHub link after checking the run, repository, revision and attempt. A run
link alone means no capture was linked. Missing or ambiguous bundles never
change the verdict for optional evidence.

For a required visual check on specific files, set `capturePaths` on an
evidence-enabled dispatch suite instead of `capture`. For example,
`"capturePaths": ["src/screens/**"]` selects the suite when either side of
a rename matches and requires the artifact before promotion or completion.
Set `captureInput` to a workflow boolean input name to enable a fixture
only on matching changes. For example, `"captureInput": "show_fixture"`
sends `show_fixture=true` alongside the usual inputs and uses a distinct
dispatch receipt. Leave the workflow input off by default. The input name
must be distinct from `candidate_sha` and all fixed dispatch inputs.
Other paths keep their usual checks. A successful job without the bundle
reports missing evidence on the tracker. The reviewed workflow must exercise
the changed screen, assert its expected state and upload the capture. The
worker validates the artifact identity only. It cannot inspect its contents.
HexyBot does not inspect the images or copy them into the tracker.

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
default-branch revision. A missing dispatch receipt blocks automatic retries. GitHub.com's
`2026-03-10` workflow dispatch API always returns a run ID on success and
removed the legacy `return_run_details` request parameter. A lost
receipt or unexpected empty response reports `dispatch-uncertain`.
If the receipt points to a run on a different workflow revision from the
one approved at dispatch time, HexyBot reports `dispatch-ref-changed`.
Inspect Actions run history and verify the candidate and workflow revision
before proceeding. An owner can verify manually or approve a new candidate
revision for a fresh dispatch. HexyBot never guesses a run ID from a list
or repeats a dispatch with an uncertain receipt.
Each required dispatched job must include a successful step named exactly
`HexyBot verified <candidate_sha> attempt <run_attempt>` on that attempt.
The [candidate workflow](../examples/candidate.yml) runs only for repositories
enrolled in the `HEXYBOT_REPOSITORIES` JSON array of numeric
`owner_id/repository_id` strings. Protect workflow edits and
review the actual test command. A step name alone cannot prove test quality.

Tracker verification requires continued eligibility. Maintenance verification
continues after the original signal clears, until the PR closes or merges.
Keep the same source, repository visibility, branch and verification policy.
Use one persistent SQLite database per installation. Comment delivery is
acknowledged after success. Linear and QA retries reuse a stable receipt.
For Plan, reconcile ambiguous writes manually before retrying. Investigate
`report-pending` or `report-blocked` before clearing any local state.

Verification follows draft publication and gates QA reporting. Configure GitHub required checks separately to
enforce merge protection. Without verification rules the local sandbox
result alone permits the QA comment. Live device execution, automated
cross-provider task linking and live tracker handoff remain pilot work.

For a verified state change, set a Linear or Plan binding's
`qaState` to a distinct QA state ID (Plan column ID as a string). This
requires `writeEnv` and verification suites. The destination must be a
`started` state in the bound team or project. The worker rechecks ownership
and eligibility after reading the destination and before writing. Review
downstream project automations before enabling this. Tracker APIs can race
concurrent edits and a state change removes the issue from intake.

## Plan a change from a report

Run the [read-only planner](../scripts/delivery-plan.ts) on a trusted local
clone. Keep the configuration and report in private files. Select disjoint
source directories and check IDs once per repository. For example, save
the following as `areas.json`.

```json
[
  { "root": "src/", "checks": ["preserve-answer"] },
  { "root": "test/", "checks": ["preserve-answer"] }
]
```

```sh
node scripts/delivery-plan.ts /private/project "$(git -C /private/project rev-parse HEAD)" /private/areas.json /private/report.txt
```

The planner reads regular source blobs from the specified Git revision
without checking out or running the project. It ranks likely code and
tests by matching report terms against paths and content. It follows two
levels of relative JavaScript and TypeScript imports within the approved
directories. Review the returned paths privately. A proposed sibling test
is a suggestion. A check ID names a trusted verifier selected by the
operator. Neither grants edit or execution access.

This heuristic can miss indirect behavior, aliases, dynamic imports and
terms in other languages. It includes up to ten likely implementation
files, six tests and 24 related files. Large targets exceed 32 KiB and
oversize targets exceed 48 KiB. Files over 256 KiB are counted and omitted.
In Git tree order, files that would exceed 10,000 selected files or 64 MiB
of content also increment `omitted`. Later smaller files can still fit.
If `omitted` is nonzero, narrow the enrolled roots to check missed areas.
Replan when the commit or report changes.

## Require tracker acceptance checks

In a private repository, a tracker draft scope may specify one to three
distinct `criteria`. Each check must come from the trusted installation
policy and run independently of the proposed test code. Do not derive
commands from an issue, chat message or model response. To allow a new
test, include its exact path in `paths` and `newTests` and supply criteria.

```json
{
  "paths": ["src/answer.ts", "src/answer.test.ts"],
  "newTests": ["src/answer.test.ts"],
  "buildPaths": ["src/answer.ts", "src/answer.test.ts"],
  "image": "local/verify@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  "check": ["/trusted/base"],
  "criteria": [{ "id": "preserve-answer", "check": ["/trusted/answer"] }]
}
```

The worker checks the candidate and subsequent managed repairs. A skipped
draft workflow that uses offline verification also reruns every criterion
on the published head. A failing check blocks that promotion path. Invalid
scope settings can report `invalid-acceptance-policy`. These checks
cover the named engineering behaviors. Device acceptance and release
authorization remain separate decisions.

## Sparse draft checks

For a large repository set `buildPaths` in the draft scope to the exact
files needed to run its offline checks, including every editable and context
path. The verifier hashes the complete Git manifest and fetches only selected
blobs. It preserves all excluded hashes when deriving the candidate tree.
The same blob and byte budgets apply to selected content. Include every
approved new test in `buildPaths`. The baseline omits those files and the
candidate must contain them. Sparse mode rejects other creation, deletion,
sensitive selections and truncated manifests. The limit is
50,000 manifest entries. A sparse check proves only the selected scope.
Require full integration suites before merging. `contextPaths` gives the model
additional read-only context and `revisions` bounds candidate corrections.

## Repair a published tracker draft

For a private repository with coordination mode `enforce`, set
`installation` to the decimal GitHub installation ID as a string. To
opt in before publishing a draft, add a rule keyed by the same tracker
name as its draft scope. For example, a policy fragment for tracker `qa`
could use the following synthetic IDs.

```json
{
  "repairs": {
    "qa": {
      "author": 7,
      "owners": [12],
      "reviewers": [8],
      "checks": [{ "app": 15368, "name": "CI" }],
      "workflow": 42,
      "rounds": 1
    }
  }
}
```

Use the draft bot's numeric user ID for author and independent reviewer
bot IDs. Owners identify human reviewers. Only current bot change requests
or failures in the configured required Actions workflow trigger repairs.
Omit workflow for review repairs alone. Use an approval-compatible draft
scope with a digest-pinned image and check arguments under 240 characters.
The read token needs checks, pull requests, contents and Actions read.
The existing draft writer needs contents write. Keep one scheduled writer
and a persistent database. The inbox monitor can remain read-only.

Each repair counts toward any configured daily cap. Allow one to three rounds and
budget for the original draft too. On subsequent polls the worker matches
the publication receipt, ticket revision, original scope, base, head and
tree. It checks live eligibility and ownership again during execution.
An edited ticket, changed branch or stale base stops automatic repair.
Old drafts without a receipt cannot opt in retroactively. Successful
updates replace the expected commit and verification tree together.
Verification resumes on a later poll. Investigate blocked, ambiguous,
held or uncertain attempts before manual recovery. Never clear an attempt
to retry a possibly successful push. Remove the rule to disable repairs.
This option does not mark drafts ready, approve or merge them.

### Choose when to review

The worker reads current GitHub reviews silently by default.
For a private source with repairs enabled, choose one policy.

- To require every configured reviewer bot to approve the current draft,
  include the source in `"requestReview": ["qa"]`. By default this waits
  silently. The repository must review drafts automatically or receive a
  request while the draft is open.
- If the repository starts review when a PR becomes ready, set
  `"reviewOnReady": true` on the tracker binding instead. This requires
  GitHub-managed completion and repository-enforced merge rules. The
  worker never requests review in this mode. It treats the configured
  reviewer bots equally. Their absence or a summary alone does not hold
  the draft. A pending required review can start on promotion in this
  mode. Change requests and open inline feedback still block promotion. A current
  change request from any of those bots can trigger bounded repair, even
  after promotion. GitHub enforces required reviews and checks on merge.

For an It's a Plan source with GitHub-managed completion that requires a
draft review, set `"planReviewCommand": "qa"` at the top level alongside
`"requestReview": ["qa"]`. Use the actual source name in both settings.
While waiting for approval, the worker rechecks eligibility, ownership and
the bot draft, then posts the fixed comment `/review` once per PR head.
A new commit needs fresh approval. The command and `reviewMention` are
mutually exclusive and share a durable receipt. A lost response leaves
`review-uncertain` for inspection and never triggers an automatic resend.
For a reviewer that verifies the Plan API issue ID and commit, also set
`"planReviewMarker": true`. This appends a hidden
`<!-- hexybot-plan:ISSUE_ID:HEAD_SHA -->` line to the same comment. The
ID remains visible in the comment source. Only use this on repositories
where readers may see that identifier. The reviewer must independently
verify the GitHub App, repository, draft owner, branch and current head.
Remove both settings to resume silent waiting.

For a specific recipient in draft review mode, set `reviewMention` on the
repair rule to a configured reviewer bot or owner’s numeric GitHub ID.
While waiting for bot approval the worker verifies the recipient, ticket,
ownership and bot branch, then sends `@login Please review this draft.`
once per head. The login includes the full `[bot]` suffix for bot accounts.
The mention does not grant approval or repair rights.
The writer needs pull request comment access. Inspect GitHub before
recovering a `review-uncertain` result. The worker never blindly repeats
the message. Missing, pending and failed checks do not trigger mentions.

### Hand a verified draft to repository automation

Add a private source to `promoteDrafts` with one of the review policies
above only if your repository enforces required checks and approvals.
Promotion alone ends when the draft is ready. The optional tracker completion
policy below can also merge. Use only one merge controller.

The repair workflow ID must match the single pull request verification
suite. Its jobs must match the configured checks. Every other suite must
be a dispatch with evidence enabled, apply to the change and pass. Set
`capture: true` for a required artifact during promotion. The worker
posts verified links on the PR, checks the original ticket, base, head,
bot identity, review policy and open discussions again, then marks
the draft ready. Missing pages or a moved base stop promotion. Skipped
draft jobs never count as passing CI. A skipped workflow fails by default.
Set `deferSkippedDraftRun: true` only on a pull request suite whose workflow
intentionally skips drafts and runs on `ready_for_review`. The worker waits
only when every required job was skipped on the matching draft run. A
missing job, a failed job or a skipped run on a ready PR still fails.
GitHub's ready mutation has no expected-head argument, so changes can
race the final check. Require fresh approvals and CI for the merge head.

## Finish a Linear issue after merge

For private Linear tickets created in a team chat thread, the optional
[chat QA gate](team-chat.md#require-qa-before-the-worker-closes-linear)
can hold the Done transition for human acceptance of the verified merge.

This experimental path is off by default. Use a private repository with
strict branch protection, squash merges and a writer without bypass rights.
Require independent current-head reviews, successful CI and up-to-date
branches. GitHub pins the merge head but cannot atomically pin the base,
Linear authorization or thread state. A squash can trigger deployments.

Start with a label-only Linear binding, enforced coordination, verified
draft scope, bounded repairs, review policy and promotion as above.
Add these fields to the binding using your own IDs.

```json
{
  "labelActors": ["trusted-linear-user-id"],
  "cancelAuthor": 12345,
  "statusComment": true,
  "writeEnv": "LINEAR_WRITE",
  "doneState": "team-completed-state-id",
  "mergeController": "github"
}
```

Use the same bot ID for cancellation and repairs. Set `evidence: true` on
every verification suite. By default a single PR suite must pass on the draft.
For a ready-only gate, configure separate dispatched verification as above
or the isolated check below.
Before intake, the worker checks the repair workflow ID and check names
against the PR suite. The Linear writer needs permission to comment and
update issues. Omit `qaState`. Done means the verified change landed,
without making a claim about production deployment.

Choose one merge controller per binding. Label attribution alone never
enables merging.

- Use `github` when repository automation already queues a squash merge on
  promotion. HexyBot records the verified draft before marking it ready
  and never calls the merge API. GitHub must enforce your merge rules
  independently. The repository can merge between polls, even if the
  ticket later changes. HexyBot rechecks the workflows on the merged PR
  and uses existing dispatch receipts only. Missing evidence blocks Done.
- Use `worker` only if no other automation owns the merge. Give the GitHub
  writer merge permission. HexyBot refuses a direct merge if native
  auto-merge or a merge queue already owns the PR. It cannot detect a
  competing workflow that has yet to act.

For GitHub-managed merges with a single ready-only PR workflow and no
dispatched suites, the Linear binding can opt into `offlineDraftCheck: true`.
Set `deferSkippedDraftRun: true` and `evidence: true` on that workflow.
Include every editable path in the draft scope's explicit `buildPaths`.
If the review policy permits and all configured jobs were skipped on the
current draft, HexyBot reruns the trusted check and any regression probe
on that exact commit in the pinned offline sandbox. It records the skipped
workflow and rechecks its attempt, review and refs before marking ready.
A missing run or a failed job cannot use this path. A skipped workflow
still cannot authorize Done. GitHub must run and enforce the real gate
on promotion. Omit `offlineDraftCheck` when disabling completion.

Route the issue and set its intake state before applying the trigger label.
The last relevant history entry must show an allowed actor adding that label.
A later edit to the title, description, team, project, state, assignment,
delegation, any routing label or the ignore label invalidates it, as does
archiving or trashing the ticket. Reapply the trigger after such a change.
Fresh authorization checks read history only for the ticket being checked.
Incomplete history (over 100 events) blocks the binding. Existing ownership,
assignment, scope and cancellation checks still apply. Enable this on new
work only, since policy changes invalidate existing draft receipts.

For GitHub-managed merges, promotion keeps the draft evidence on the ticket
and reports that checks are pending. The worker evaluates the gate on the
next poll because GitHub may still show the skipped draft run immediately
after promotion. If GitHub reports both a skipped draft gate and a failed
ready gate, the worker checks the two runs against the configured workflow,
PR, repository, branch and commit. Only a newer failure may trigger repair.
Duplicate checks never establish a passing gate.

After promotion the worker returns failed CI or requested changes to draft
for bounded repair. Worker-managed merging still requires independent
approval on the current head, all verification runs and required artifacts,
and no open review threads. A skipped check cannot authorize a merge. The next poll
confirms the squash parent, tested tree and default branch ancestry before
updating the progress comment and moving the ticket to Done. A lost merge
response uses the same local receipt. If Linear accepts Done but its
response is lost, the next poll verifies the completed issue and the
recorded squash independently of intake without writing to Linear again.
Investigate `completion-blocked` before changing the ticket. Pause the worker before removing `doneState`
and `mergeController`. This stops worker merges. It does not cancel
repository automation. Keep the database for recovery.

## Finish an It’s a Plan issue after merge

Use the same private repository, repair rules, review policy, promotion,
verification and merge controller as the [Linear completion
policy](#finish-a-linear-issue-after-merge). On the Plan binding set
`labelActors` to trusted Plan user IDs, `cancelAuthor` to the GitHub App
bot user ID and `doneState` to the numeric ID of a completed column as a
string. Keep `statusComment` enabled and omit `qaState`.

Apply the trigger last. HexyBot checks the newest 100 history entries for
the issue and requires an authorized trigger addition. Only the same actor
can finish routing it by adding the configured repository label or moving
it into the configured intake column after tagging. Comment edits and
deletions do not invalidate the trigger. Reapply the trigger after other
changes or if its history is no longer visible.

After verified merge the worker updates the progress comment, checks the
destination column in the bound project and moves the issue. If the write
response is lost, it confirms the completed column and merge receipt before
finishing. Enabling completion does not grant authority over old drafts
without a matching publication receipt.

## Cancel by removing the Linear trigger label

For label-only Linear or Plan intake in a private repository, set `cancelAuthor`
on the tracker to the GitHub bot's numeric user ID. Use enforced
coordination, persistent storage and a dedicated installation. This
setting excludes delegation and ready-only triggers. Keep the scoped
pull request writer available even when discovery finds zero issues.

During draft creation and repair the worker checks the label every
30 seconds and signals cancellation to running inference and verification.
On subsequent polls it checks missing tickets directly against the tracker.
A missing list entry, changed state or incomplete label response alone
cannot authorize closing a PR. The worker rechecks the label, bot identity,
repository, base branch and exact recorded branch and commit before
requesting closure. It reads GitHub again after the request. If a merge
wins the race, the local result is `completed`. It never reverts a merge
or deletes a branch. A changed open head requires operator inspection.

The worker records the expected commit before sending a PR creation
request. If GitHub accepts it but the reply is lost, a later poll looks
up the exact branch. Zero or multiple matches leave the job
`cancel-blocked` for another check. Inspect persistent blocks manually.

Cancellation is best effort. GitHub and the tracker cannot commit changes
atomically. A push already in flight can finish, and a label removed
and restored between checks can go unnoticed. Only drafts published with
this setting have cancellation receipts. A cancelled job stays terminal
when retagged. Use a new ticket to restart. Remove the setting to stop
automatic closure.

## Approve a scope for one tracker ticket

Use `ticketDrafts` in the private worker policy to replace the source's
default draft scope for one ticket. Key it by source name and the stable API
issue ID (the numeric ID as a string for It's a Plan, not the board sequence).
The value is a complete draft scope. For example, set
`ticketDrafts.plan["5"]` to a scope with the two approved paths, pinned
verifier image, check and regression commands for that ticket. Keep the
verifier independent of editable tests. Set `largeTargets: true` in that
scope only if a target needs up to 48 KiB. The combined input still has a
96 KiB limit. Other tickets keep their source defaults.

The ticket still needs the configured state, labels and repository route.
Keep the scope in place through verification and repairs. Remove it after
handoff. To stop work, remove the trigger or use the ignore label before
removing an override, since the source default can also authorize drafts.

## Link a Plan copy to its Linear original

Configure both trackers in the same repository worker and database. Use
`coordination.mode` set to `enforce` for persistent ownership. For a dry
run use `observe`. Add this to the worker policy before tagging a copy.

```json
{
  "mirrors": [{ "plan": "board", "ticket": "5", "linear": "team", "issue": "original-uuid" }]
}
```

Use the configured source names, numeric Plan API ID and Linear issue UUID.
Titles, display numbers and links in issue descriptions cannot establish a
match. The Linear binding supplies the organization, team, project and read
credential. For an unprojected original use a dedicated binding with
`project: "unprojected"` and the exact issue UUID. If coordination mode is
unset, only mapped tickets are held for configuration.
The worker checks the original even outside the ready queue. Existing job
records take precedence. If both sides already have jobs, the worker reports
`mirror-conflict` for that pair and continues checking other tickets. Pause
the pair and reconcile both jobs manually. Preserve both receipts. An assigned, delegated, tagged, ignored, started or closed Linear
issue prevents a new Plan draft. In the other direction, a Plan assignment,
delegation, active or completed column prevents a new Linear draft. A
canceled Plan copy releases that initial hold. Linear wins simultaneous
tags on otherwise idle tickets. An incomplete lookup blocks intake and is
retried. External activity holds the copy while that activity continues.
The worker rechecks eligibility and claims the pair in the same SQLite
transaction as the job and budget. Discovery alone never claims a pair.

A second tag does not transfer work, including after restart or completion.
With status comments enabled, an eligible duplicate gets one notice and the
owner keeps its progress comment. The duplicate receives no private links.
If this notice loses its receipt, follow the same recovery steps for
`missing-comment-receipt` on the copy. The original keeps ownership.
Keep both mappings and the database. For intentional reassignment, stop
the old route and reconcile outstanding work before changing the mapping.
This does not coordinate independent workers with separate databases.

### Verify a workflow-only base change

For a GitHub-managed merge, an operator can pin one reviewed workflow
upgrade in the repository policy with `workflowAdvance`. Supply the exact
bot PR commit in `head`, the new default-branch commit in `next`, and the
existing workflow file in `path`. Use this when a verification workflow
lands after the bot opened its draft. For subsequent corrections, list up to
four intermediate commit IDs in `via`, oldest first. Every commit must be
a direct child of its predecessor starting at the recorded base, and
each must change only that workflow by default.

If an independent source change landed between workflow updates, an
operator may list its exact intermediate `commit` and complete `paths`
in a `sourceChanges` array. Only edits to existing regular JS/TS files
under `src/` qualify, up to 16 per commit. Review their independence
before pinning. The worker rejects overlap with the draft, unlisted
edits, mode changes and merges. The final workflow commit must still update only the workflow.

If a reviewed pnpm update landed immediately afterward, the separate
top-level `pnpmAdvance` option pins the exact current draft `head` and
the new base `next`. Keep the original workflow pin intact. The new commit
must change both existing root files `pnpm-lock.yaml` and
`pnpm-workspace.yaml` and nothing else. The draft must leave both intact.
For subsequent reviewed application commits, optionally include
`sourceCommits` in `pnpmAdvance`, in parent order (up to four exact SHAs).
Each commit may change up to 128 files. It can add or modify regular TypeScript or JavaScript files in
`src/`, translation JSON in `src/i18n/` or store text in
`fastlane/metadata/<locale>/`. It can also modify existing
`packages/expo-e2e/tests/<name>.spec.cjs` files directly in that directory.
Review independence before pinning. Each tree
must reconstruct exactly without deletions, mode changes or draft overlap.

For a reviewed upstream edit above a single changed draft line, optionally set
`pnpmAdvance.sharedLine` to the final source `commit`, source `path` and
one-based original `line`. This permits a fifth pinned source commit. Only
that final commit may share that file and modify existing
`maestro/<name>.yaml` flows or `maestro/README.md`. The worker verifies all three blobs, requires
a unique seven-line window centered on the draft line and an unchanged suffix starting
three lines before the replacement. It computes the expected merged blob
and tree independently. Any other overlap blocks promotion.

For later reviewed commits, `pnpmAdvance.disjointCommits` accepts up to 24
exact SHAs in parent order after `sourceCommits`. Each may change up to 128
regular files under the preceding source rules, including existing Maestro
flows and README. These commits may also add, modify or remove PNG and JPG
files under `assets/`, remove JS or TS source under `src/`, and update existing
`docs/open-source-attributions.md` and `test-contracts/e2e-selectors.json`, plus
the existing `generatedAttributions.json` and `generatedAttributions.sha256`
under `src/features/attributions/`.
By default later commits must be disjoint from the draft. To permit a
reviewed edit below the same line, set `sharedLine.suffixCommit` to one SHA
or an ordered list of distinct SHAs from `disjointCommits`. Include the full
manifest for each in `tooling`. At each step the worker verifies the hash of
the previous reconstructed blob and checks the next edit. Each suffix edit must
preserve every line from the start through three lines past the relocated
replacement, with unique context. For later edits above the replacement,
list their SHAs in order in `sharedLine.prefixCommits` with full manifests.
These must preserve everything from three lines before the replacement to
the end of the file. For edits on both sides, use an ordered
`sharedLine.mergedBlobs` list. Each entry pins the later `commit`, the
one-based replacement `line` after that commit and the expected Git blob
`sha` from an independently verified clean merge. Include the full tooling
manifest. The worker requires the original line and three lines on each
side to match uniquely, applies just the replacement to the updated file
and checks the resulting blob hash. Reject conflicts before pinning.
Each commit may appear in only one list. The worker
tracks the relocated line after each edit. Other overlaps block promotion.
Verify independence before pinning. The last SHA becomes the verification base.

When a disjoint commit also changes build tooling, add a `pnpmAdvance.tooling`
entry with its exact `commit` and complete set of changed `paths`. Review the
full diff, including gate behavior, before pinning. This permits updates to
existing workflows except the pinned verification workflow, existing
`package.json`, `index.ts`, `app.config.ts`, `specs/api-app/openapi.yaml` and
`test-contracts/questionnaire-catalog-literals.json`,
and additions or edits to AGENTS and TESTING markdown,
Markdown files under docs, CJS/MJS scripts and their `__tests__` files, and Maestro
subflows. The same complete manifest may include removing a Maestro subflow
or modifying existing Expo E2E `e2e-seed.cjs` and `e2e-seed.test.cjs` files
under `tests/helpers` or `tests/fixtures`. The existing
`scripts/maestro-seed-preflight.sh` may change with its file mode preserved,
including executable mode. New shell scripts and mode changes remain blocked.
A later commit may update the existing root `pnpm-lock.yaml`
only alongside a change to the existing root `package.json`. Both paths
must appear in that commit’s complete manifest. Check the dependency diff
before pinning and require fresh verification against the new base.
Missing or extra paths and new workflows block verification.
Keep the pins and a compatible worker until both tracker completion and the
local receipt are confirmed. If a rollback interrupts completion after merge,
restore that worker and its pins and let it reconcile the existing merge.
A historical skipped draft run can only defer a gate. The ready PR still
needs a successful run on the current base.

Verification dispatches use the new base. Historical skipped draft checks
can defer a ready-only gate, but a successful gate must use the new base.
Use only with a required PR gate that tests the merge result. Checks on the draft cover its original source tree.
The candidate
must retain the original workflow. The worker verifies both trees, checks
the new base, and reconstructs the expected squash tree independently.
The PR head and original receipts stay intact. GitHub may record the
original or an intermediate base on PR runs for an unchanged gate workflow. The worker accepts
those verified bases only for a different workflow path and still selects the
latest matching run. Dispatches must use the new base. Keep the pin until tracker
completion is confirmed. Automatic repairs are disabled by default on a changed base.

### Repair formatting on a pinned draft

For a GitHub-managed draft, an operator may add `formatRepair` to
`workflowAdvance`. Pin one existing target in `path` and a trusted formatter
`image` by digest. This permits one formatting repair of the pinned head
after a verified CI failure. A review request alone cannot trigger it.
The sandbox runs `/check/format` with the path and only that file mounted.
The image must reject syntax or semantic changes and emit the equivalent
formatted file as canonical base64 without a newline. The worker requires
a reproducible difference, stable second pass and unchanged content apart
from whitespace and optional trailing commas. The original behavioral and
regression checks must pass on both versions. Only the recorded repair
commit inherits the pin. Review, verification and evidence are evaluated
again for its new head.
