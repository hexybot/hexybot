# Model routing and recovery

## Choose the model by task

The default review uses the repository’s `HEXYBOT_PROVIDER` and `HEXYBOT_MODEL` variables with `HEXYBOT_MODEL_KEY`. Add named profiles in the `HEXYBOT_REVIEW_PROFILES` Actions variable. Each entry selects a provider, model and secret name.

```json
{
  "deep": {
    "provider": "openai",
    "model": "gpt-5-mini",
    "secret": "HEXYBOT_MODEL_KEY_DEEP"
  }
}
```

Create each named review secret in the protected [`hexybot-reason` environment](review.md#protect-review-credentials). The supplied workflow explicitly allows the default key and suffixes `_DEEP`, `_FAST` and `_SECONDARY`. For another name extend both static selectors in the reason job. Unknown names receive no credential. A maintainer can post `/hexybot review deep` to request that profile on an eligible PR. HexyBot checks authorization before handing off to the job that receives the selected key. An unknown profile fails before inference. The default remains a single model call.

For the [GitHub App](gateway.md), put the same named entries under `profiles` in the policy. Set `"routes": {"triage": "default", "draft": "deep"}` to choose a profile for each stage. Inject named keys as environment variables with their configured names. Default App profiles still read `CMD_API_KEY` or `OPENAI_API_KEY`. Profile changes that affect active routes change the policy revision.

## Resume a draft or start over

HexyBot saves a validated draft patch before verification. A retry reuses it when the task inputs, pinned base and policy still match. The worker checks current authorization and runs verification again. Transient HTTP failures such as rate limits or provider outages get delayed retries within `maxAttempts`. Each new model call reserves budget. A cached patch needs no new inference.

```sh
node dist/cli.js admin retry policy.json tasks.sqlite TASK_ID
node dist/cli.js admin restart policy.json tasks.sqlite TASK_ID
```

`retry` resumes a failed task with its checkpoint. `restart` clears the selected failed draft’s checkpoint and starts a fresh attempt sequence under the same approval and daily budget. It is available before branch publication is attempted. If publication may already have happened, use `retry` to reconcile the task branch and PR. Checkpoints can contain source. Keep the SQLite database private and include it in your retention policy.

Provider API calls produce one response per request. If one stops halfway through generation, the worker can reuse only a previously validated checkpoint. Local ACP review starts fresh by default. [Use a named session](acp.md#resume-an-interrupted-review) to recover interrupted work with a compatible agent.

## Council review

Set the Actions variable `HEXYBOT_COUNCIL` to `["default","deep"]` after
configuring the deep profile above. Request `@hexybot review council` on an
eligible PR. A council takes two or three distinct profile names in order.
Reserve the name `council` for the command. Without that variable, existing
named profiles keep their original behavior.

1. The first reviewer looks for changes in behavior.
2. The second focuses on failure cases and missing tests.
3. The optional third checks compatibility, concurrency and state transitions.

Each receives the same bounded diff and its own brief. One reason job runs
the calls concurrently, without sharing responses. It has access to all
selected credentials. Enable the [conditional advisor](knowledge.md) to defer
a third call until there is a disputed location or a reported context gap. Use profiles whose providers are authorized to receive
the same code. A shared model with different briefs gives two perspectives
but does not provide model diversity. A missing key stops dispatch. An empty
snapshot costs nothing. Each nonempty review uses one call per profile with
no automatic retries. Requesting a new council repeats those calls.

The publisher rechecks the PR and every changed-line anchor. It combines
reports at the same path and line when evidence, suggestion and replacement
match exactly, even under different titles. It shows each reported severity
and keeps the highest-severity wording. Separate explanations survive a shared title. In inline reviews additional findings on the same line have expandable details.
The comment shows up to ten findings. Invalid or oversized reports stop the
run. Silence from a reviewer does not count as approval. The council cannot
merge or publish a patch.

### Optional second review

After updating the pinned Action, add a top-level `verify` list to the
`HEXYBOT_ORCHESTRATION` JSON. For example, with a council already configured,
`{"verify":["default","council"]}` enables a second pass for direct requests
using those names. Keep any existing routes, teams and routers in this object.
Remove the list to disable the extra call. Unknown or repeated names fail setup.

This applies to fixed review and handle routes in GitHub Actions only. Drafts, adaptive
choices and deterministic runtime reports keep their existing budgets. The
call counts below exclude this optional pass. Add at most one call and
90 seconds per nonempty candidate batch. No candidates means no extra call.

The solo profile, first council profile or team lead receives a fresh request
with the eligible files and all validated candidates, including other
reviewers’ wording. To send caller source to this model, explicitly set the
Actions variable `HEXYBOT_REVIEW_CALLER_SOURCE=true` with an approved
caller map. The prepare job may fetch one small caller excerpt from the
pinned PR head after matching its indexed blob. The
second pass sees it only when a candidate concerns its target file. Missing
or invalid source leaves the ordinary diff-based check in place. Enable this only if the provider may receive that material.
This uses the same model with a separate prompt. It can still repeat mistakes.
The reviewer looks for guards, adapters and caller updates that prevent the
reported failure. Historical caller names alone cannot establish a regression.

Only supported findings are shown. The summary counts contradicted claims,
missing evidence and duplicate reports separately. A duplicate must refer to
an earlier supported finding at the same location. HexyBot checks all original
anchors and decision references again before publication. A malformed,
oversized or incomplete response stops the review. The model cannot write,
authorize a fix or change a finding. A second pass does not run tests.

## Named teams and task routing

Use a team when one lead should weigh specialist advice and produce the
final answer. A [PandaCode-style lead and worker setup](https://github.com/aicodeking/pandacode/blob/main/docs/architect-workers.md)
inspired this design. HexyBot runs a single round. The lead assigns one
question to each of one or two specialists, then receives their bounded
notes. Specialists see the original input and their own assignment. Only
the lead produces the final findings or patch. Workers cannot run commands
or publish. Checks, permissions and publication stay with HexyBot.

| Request                   | Recommended use                                       | Maximum calls |
| ------------------------- | ----------------------------------------------------- | ------------: |
| `@hexybot review default` | Quick review from the base profile                    |             1 |
| `@hexybot review council` | Independent opinions on a risky change                |           2–3 |
| `@hexybot review team`    | One lead reconciles specialist advice                 |           3–4 |
| `@hexybot handle`         | Follow the PR handle route after deterministic checks |           0–4 |
| Approved draft            | One author, or a configured team                      |      1 or 3–4 |

### Set up an installation

Copy [the settings example](../examples/orchestration.json) and change the
provider, profiles and routes. Run the offline check from the built repo.

```sh
node dist/cli.js orchestration examples/orchestration.json
```

The output shows model destinations and maximum calls. For an installation
with three providers, try [the mixed model example](../examples/mixed-models.json).
Ordinary reviews cost one call. Handling a PR can ask Command Code, OpenAI
and Anthropic independently. An approved draft uses Command Code as the lead
with two specialists and needs a four-call budget.

Export and inspect a GitHub CLI variable file locally. It contains model IDs,
routes and secret names. Keep actual keys out of settings files.

```sh
node dist/cli.js orchestration examples/mixed-models.json --github > hexybot.env
cat hexybot.env
```

Before applying, provision the corresponding review and draft secrets and
check that each provider can receive the code. Apply to a new repository
with `gh variable set --repo OWNER/REPO --env-file hexybot.env`.
GitHub CLI updates variables individually. For an existing installation,
pause the affected workflows during changes and remove obsolete variables
explicitly. Missing fields leave previous values in place. The export
accepts the secret names supported by the shipped workflows.

For manual setup, use the JSON output without `--github`. Copy each value under
`variables` into the corresponding GitHub Actions variable. JSON values are
strings, so use their decoded contents. Store credentials separately as
Actions secrets. For example, to see one raw value use
`node dist/cli.js orchestration examples/orchestration.json | jq -r .variables.HEXYBOT_ORCHESTRATION`.
The checker verifies structure and profile references. It cannot verify
provider access, quota or secret availability.

The example reuses one Command Code model under two names. To mix providers,
change the edge profile to another provider, model and matching secret.
Authorize every participant to receive the full input. Lead and worker
profiles may use different providers. Only choose providers allowed to
exchange notes. Names must be unique within each team.

Omit `routes` to keep ordinary requests on one profile. Use `review` for
unqualified PR reviews and `handle` for PR handling. Explicit review names
override those defaults. Issue triage stays separate. A team named `backend`
can be requested with `@hexybot review backend`. Team names share a namespace
with profiles. Remove the draft route to retain the existing draft policy.

### Team drafts

For the draft and issue intake workflows in GitHub Actions, set `routes.draft` to a team
name and raise the draft policy's `maxCalls` to at least the team's call count.
This checks the per-run ceiling. It does not meter spending across GitHub Actions runs.
The team takes precedence over the draft model. Changing the team changes the
approval digest. The examples use `HEXYBOT_DRAFT_MODEL_KEY` for the default draft credential. HexyBot’s own installation maps it to the existing review key.
For a named profile referencing `HEXYBOT_MODEL_KEY_DEEP`, create a dedicated
`HEXYBOT_DRAFT_MODEL_KEY_DEEP` secret. FAST and SECONDARY follow the same
pattern. The team draft step can access all three configured draft credentials.
Only provision the ones needed. No worker can expand the approved file list.

## Future implementation workers

For implementation, assign one worker to each independent change and use separate worktrees. Keep publication with the parent worker. Reserve budget before dispatch. Persist child task IDs, input revisions, dispositions and validated artifacts so a resumed parent can reuse completed work. For a harness that supports session resume, store its session reference scoped to the task and execution environment. If the harness cannot resume that session, restart the current step from its latest usable checkpoint.

PandaCode separates architect and worker profiles and considers provider and model diversity for council reviewers. T3 Code distinguishes provider-native agents from delegated workers that can choose a model and worktree. ZCode uses isolated contexts and includes a read-only Explore role. Those patterns fit a bot whose commands run without a developer watching the entire session. [PandaCode architect and workers](https://github.com/aicodeking/pandacode/blob/main/docs/architect-workers.md) · [T3 Code delegation](https://github.com/pingdotgg/t3code/blob/main/docs/user/subagents.md) · [ZCode subagents](https://zcode.z.ai/en/docs/subagents)

## Additional Pi models

Use `pi/<provider>` and an explicit model ID to route through HexyBot's installed
Pi catalog. List IDs locally without contacting a provider.

```sh
node dist/cli.js models pi/anthropic
node dist/cli.js models pi/openrouter
node dist/cli.js review --staged --provider pi/anthropic --model YOUR_MODEL_ID
```

Set `HEXYBOT_PI_API_KEY` for local review and default gateway routes. GitHub Actions
review profiles use their named Actions secrets. Draft workflows in GitHub Actions use the separate
`HEXYBOT_DRAFT_MODEL_KEY`. Each call uses the selected key and static chat model.
This API-key path covers Anthropic, Google, OpenRouter, DeepSeek, Z.AI and the
other integrations listed in the [installation schema](../schema/installation.json).
See [gateway providers](providers.md) for Codex device login, ordered API keys and ACP routing. Providers that need ambient
cloud credentials, local accounts or runtime model discovery require a separate
integration. Exact available models come from the pinned SDK catalog.

## Gateway team recovery

In a gateway installation policy set `routes.draft` to the lead profile and
`draftWorkers` to one or two other profile names, for example `["edge"]`.
These names come from the policy's own `profiles`. GitHub Actions workflows
use the separate orchestration variable described above. Set the gateway
daily call limit high enough for triage, both lead calls and each specialist.

The SQLite queue stores the validated assignment list and completed notes
privately. After an interrupted call, retry reuses matching work. A change
to the input, instructions or roster prevents reuse. Each new provider call
rechecks authorization and consumes a reservation. A failed worker does not
discard another worker's successful response. Use the admin restart command
to clear both notes and the patch before publication. Completion, cancellation
and tenant deletion remove saved notes. Protect the database and backups as
source code. Schema version 4 requires a matching gateway binary. Stop old
workers and back up the database before upgrading. To downgrade, restore
the backup with the matching older binary. See [draft verification](router.md#escalate-verified-drafts-in-the-approval-gateway).

## Resume a draft in GitHub Actions

Set a dedicated `HEXYBOT_CHECKPOINT_KEY` repository secret to 32 random bytes
encoded as 64 lowercase hex characters. Store it separately from model and App
credentials. For a new installation with no existing checkpoint key, run this
inside the destination repository.

```sh
openssl rand -hex 32 | gh secret set HEXYBOT_CHECKPOINT_KEY
```

On failure, the manual draft and approved issue-comment workflows save an
encrypted Actions cache entry if execution reached the approved task. It can contain
specialist assignments, validated notes and the validated patch. The file is
bound to the repository ID, workflow run, approval digest and attempt. Treat cache contents as sensitive. Readers of the repository may be
able to download ciphertext. Use a different key for each repository. GitHub
may evict cache entries. Rotating the key invalidates saved files.

- **Resume** by choosing Re-run failed jobs as the original actor. Up to two
  retries are supported. A missing, altered or stale cache entry stops the run.
  The current issue, authority and base are checked again. A saved patch
  still needs to pass verification.
- **Start over** by requesting a new preview and dispatching a new approved
  run or posting a new approval. The new run has a distinct ID and never
  reads the previous run's cache. Under Actions → Caches delete only entries
  matching `hexybot-state-v1-REPOSITORY_ID-RUN_ID-` to clear that run. Existing published branches are reconciled and
  never overwritten by this operation.

Without the secret use a new run. Cancelled runners, timeouts and failures
before authorization may leave no entry. Automatic bug intake, review
comments and review follow-ups do not restore draft checkpoints. A provider
interrupted mid-response repeats that call. This does not save chain of
thought or resume a provider's private session.

## Linked work across repositories

**Partially implemented.** See the [gateway guide](gateway.md#track-linked-issues-and-stacked-prs) for current tracking, gate and issue creation commands. The coordinator below would keep one issue open while
several repositories, issues and PRs move independently. Start with tracking
existing work. Enable issue creation and draft dispatch separately.

### Example from API to React

A React ticket asks for a new delivery estimate. The API lacks the field.

1. Look for an existing API prerequisite in the allowed project. Show the
   owner a candidate match or a proposed issue with acceptance criteria,
   target repository and proposed relationship. A maintainer can also
   attach an existing human-owned PR and choose tracking only.
2. Once authorized, create the API issue if needed and record that it blocks
   the React ticket. Publish reciprocal links only where both audiences may
   see them. Keep restricted relationships in the private coordinator.
   If linking fails after creation, reconcile the recorded issue before
   retrying. Pause if the outcome of creation is uncertain.
3. Draft the additive API change and its contract test first. The React
   work can prepare fixtures in parallel if authorized. Require the merged
   API contract before starting dependent implementation by default.
   If rollout order matters, require a trusted deployment receipt for the
   target environment before releasing the UI.
4. Within React, stack a UI PR on a client-types PR. Across repositories,
   exchange a versioned contract with a verified digest. Each repository
   uses its own branches, credentials, approvals and checks.
5. Follow all three PRs through review, CI, new commits and merge. After
   the types PR merges, retarget the UI PR under repository policy and
   verify against the actual merged base, including after a squash.
   Run the agreed API and UI acceptance case before reporting completion.
   Leave issue closure to the owner unless separately authorized.

An example progress update for an authorized private audience follows.

> API merged. Client types passed CI and await review. UI is blocked on
> client types. Next action is a review from the React owner.

### Scheduling and recovery

- Keep a private plan per tenant with a root ticket, revision and explicit
  repository allowlist. Each step records its installation, repository ID,
  ticket revision, base, PRs, current heads, owner and required evidence.
  Recheck access in every repository. A shared organization or ticket link
  confers no access. Never pass another repository's checkout to a worker.
- Distinguish informational links from blocking dependencies. Require all
  incoming gates before dispatch. Allow independent branches to proceed
  within shared budgets. Reject cycles, duplicate steps and plans over
  configured limits for depth, issues, PRs or cost before writing.
- If a new prerequisite emerges mid-task, pause affected work, show the
  revised plan and obtain approval for expanded scope. Reuse a shared
  prerequisite across consumers. Cancelling one consumer must leave the
  others and any published work intact.
- Persist each intent before an external write. Use a stable key per plan,
  step and effect. Reconcile webhooks against live state on receipt and
  after downtime. Ignore stale check results. Invalidate dependent evidence
  on force-push, base change, contract change or revert. Recheck approvals
  and permissions before resuming. A closed unmerged PR or inaccessible
  prerequisite blocks dependent work pending an owner decision.
- Report partial completion explicitly. A failed release after an API merge
  needs a recovery decision. Never roll back another repository implicitly.
  Reopen the plan for review if previously accepted evidence is withdrawn.

### Other cases to exercise

- **Shared SDK upgrade** — One library release unblocks web and mobile
  independently. A failed mobile build keeps the parent open.
- **Breaking schema migration** — Expand the schema, migrate readers and
  writers, verify adoption, then remove the old field in a separate change.
- **Design-only change** — Resolve the approved Figma node, verify the
  rendered states and request design feedback without enabling cloud tools.
- **Incident investigation** — Correlate a Worker deployment with a bounded
  diagnostic summary. Stop at a private report unless a fix is authorized.
- **Duplicate reports and backports** — Link several reports to one fix,
  track required release branches separately and suppress duplicate drafts.

See [tool selection and feedback](integrations.md#task-context-selection)
for how the coordinator would request context and report progress.
