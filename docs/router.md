# Adaptive model routing

Try multiple providers on staged changes, GitHub pull requests or a local advisory task. Existing routes stay unchanged until configured. A planner can select one operator-defined scenario. It cannot create profiles, execute tools, authorize work or publish results.

## Private subscriptions and Jev

Set `codexModel` to an installed Codex model ID in a trusted local router file to add the reserved profile `codex`. Use it as planner, direct model or scenario member with your [local login](codex.md). The CLI checks login status before offering it. GitHub Actions profiles do not accept subscription credentials.

Set `jev` to `true` in a local router file or an individual GitHub Actions router and supply `TYPESAFE_API_KEY` to opt into classification. This reserves one call within the adaptive budget even if classification is skipped. Preview and reported call counts include that reservation. Direct modes skip classification. Jev receives filtered review files without caller history, or the advisory title, body and candidates. The planner gets the original input plus validated choices at confidence 0.7 or higher. Missing keys, rejected input, malformed answers and timeouts after three seconds leave planning unchanged. HexyBot emits a sanitized warning on standard error or a GitHub Actions warning annotation. HTTP 402 and recognized quota codes report exhaustion separately from rate limiting. There is no retry or additional provider. Outside CI the CLI pauses Jev for five minutes on confirmed exhaustion when private state is available. It scopes the pause to the working directory and router path under `~/.hexybot/health`. State contains only the expiry time. Rotating the key during a pause leaves the remaining cooldown in place. A successful probe clears the pause. Ephemeral Actions try again on the next run. Jev cannot select a scenario.

In this repository, `HEXYBOT_REVIEW_REPOSITORIES` accepts the same owner/repository ID pairs as `HEXYBOT_REPOSITORIES` for reviews only. Set `HEXYBOT_REVIEW_ROUTING` to a JSON object with `provider`, `model`, `profiles` and `orchestration` to override shared settings in the review workflow. For a public organization policy, set `HEXYBOT_PUBLIC_POLICY` to `true` to read it with the job token when no dedicated policy secret exists. Keep the council in `HEXYBOT_COUNCIL`. Supply Jev only to the reason step. Automatic reviews also require `HEXYBOT_AUTO_REVIEW` set to `ready` or `all`.

## Choose a mode

Copy the [example router](../examples/router.json) to a trusted location outside the checkout before using real credentials. Review every destination. An untrusted configuration could send data or a provider key to the wrong service. Remove any profiles and scenarios you do not authorize for this repository. Use separate configurations and keys for different tenants and audiences.

- `single` calls the configured single profile once.
- `speed` calls the speed profile once, skipping planning. Both direct modes use Flash in the example. Set the profiles independently to choose different models.
- `auto` prefers solo for routine work, a council for sensitive paths and moderate work, and a team for large inputs. Sensitive paths take precedence. It uses task metadata, filtered paths and size.
- `economy` considers solo scenarios only and prefers the lowest declared cost.
- `maximum` prefers a team, then a council, then solo. The configured call ceiling still applies.
- `team` and `council` each require the named kind of scenario. These five deterministic modes skip both Jev and planning. Keep a planner name in the configuration for compatibility.
- `balanced` asks the planner to prefer fewer calls and allows up to four calls including planning.
- `quality` asks the planner to prioritize correctness and allows up to five calls including planning.

The example uses DeepSeek Flash through Pi as planner. Set `planner` to `pro` or another named profile to change it. The default key is `HEXYBOT_MODEL_KEY`. The example shares it with DeepSeek Pro. The optional OpenAI profile uses `HEXYBOT_MODEL_KEY_FAST`. Use [supported API profiles](providers.md). Installed Pi model IDs are available with `node dist/cli.js models pi/deepseek`.

Preview the menu offline after building with [Node 24](review.md#build-once).

```sh
node dist/cli.js route balanced examples/router.json --staged --dry-run
node dist/cli.js route quality examples/router.json issue examples/shadow.json --dry-run
```

Dry runs show the configured menu without checking credentials. For a live call, use the trusted configuration and omit `--dry-run`. Live adaptive modes filter scenarios by key presence and the lower of the mode limit and `maxCalls`. A key's presence does not guarantee model access. The planner receives all eligible options, their purpose and the full selected task input. Every chosen member receives the task input. Treat every eligible provider as a possible data destination. Scope the menu accordingly. A call cap limits model invocations, not dollars or tokens.

A solo scenario uses one worker call. A council runs two or three independent calls in parallel. A team lead assigns work, one or two specialists answer in parallel and the lead synthesizes their notes. Add one planner call in balanced and quality modes. Failure stops the run unless the operator has explicitly configured planner recovery. Output includes the selected scenario, members, planner and call count.

Staged reviews use the existing filtered snapshot and finding validation. Other tasks produce local advisory text. Councils return separate opinions in member order. Teams return one synthesis. A draft task produces a proposed plan only. Use the existing [verified draft workflow](drafts.md) for approved changes.

## Review routing in GitHub Actions

The [hosted example](../examples/hosted-router.json) keeps ordinary reviews and PR handling on DeepSeek Flash. It adds two optional review commands. Use an Action revision containing the router and pin all review steps and the Pi source checkout to the same revision. A pinned older Action cannot read the new settings. Check other workflows that share the orchestration variable before enabling it.

```sh
node dist/cli.js orchestration examples/hosted-router.json --github
```

This prints repository variable assignments for inspection. It makes no changes to GitHub. Supply the DeepSeek key as `HEXYBOT_MODEL_KEY` in the reason environment. The optional OpenAI worker uses `HEXYBOT_MODEL_KEY_FAST`. Remove that profile and the extended team if this destination is outside the repository's policy.

- `@hexybot review balanced` lets Flash choose Flash, Pro, their independent council or a Pro-led team. The budget includes planning and allows at most four calls.
- `@hexybot review quality` also allows a five-call team with Pro leading Flash and Luna.
- `@hexybot review default` goes directly to the base profile. Choose another named profile to skip planning with that model.

Each entry under `HEXYBOT_ORCHESTRATION.routers` specifies a mode, planner profile, maximum call count and list of existing profiles, teams or the configured council. Entries cannot reference another router. Set `routes.review` or `routes.handle` to a router name to use it for ordinary reviews or PR handling. The review route also applies to automatic reviews when enabled. Issue triage and draft execution remain separate.

Preparation selects the planner and the union of eligible worker credentials. Only the reason job needs model keys. It drops choices with missing worker credentials before planning. A missing required planner key or empty menu stops the review. Invalid selections stop the review unless recovery is configured. The filtered patch goes to the planner and selected reviewers. No model runs on an empty patch or when the built-in runtime compatibility check supplies the answer.

Publication rechecks authorization, revision, effective routing policy, scenario membership and finding locations. The comment names the selected route. To roll back, remove the router entries and restore fixed routes. The CLI and GitHub Actions configuration formats differ because hosted choices refer to the existing [named teams and profiles](orchestration.md#named-teams-and-task-routing).

## Evaluate structured decisions

Use a JSON object with a short `title`, a string `body` and optionally up to 20 short `candidates` from the same authorized repository. See the [synthetic example](../examples/shadow.json). The serialized state is limited to 48 KiB. Supply sanitized evidence only. The built-in secret pattern cannot identify all sensitive data.

```sh
node dist/cli.js shadow issue examples/shadow.json
node dist/cli.js shadow issue examples/shadow.json --provider flash
node dist/cli.js shadow issue examples/shadow.json --provider luna
```

Each command sends one request. Jev uses `TYPESAFE_API_KEY`, Flash uses `DEEPSEEK_API_KEY` and Luna uses `OPENAI_API_KEY`. The [Jev Choice API](https://docs.typesafe.ai/primitives/choice) evaluates a set of questions together. A Jev confidence below 0.7 returns null. This provisional cutoff needs calibration. Flash and Luna use the same criteria with JSON answers and no confidence estimate. Ranking returns every zero-based candidate index, with uncertain Jev abstentions last. The issue result also includes the existing intake label and clarification flag.

Use the following tasks with either `shadow` or `route`.

- `issue` and `qa` assess intent, completeness, impact and likely duplicates.
- `ci` classifies failures and ranks matching signatures.
- `maintenance` flags potential breaking changes and ranks related updates.
- `review` suggests expertise and ranks supplied context or related findings.
- `draft` checks scope conflicts and ranks files or tests.
- `agent` identifies repeated failures and suggests escalation.
- `feedback` suggests learning topics without recording outcomes.
- `release` assesses user impact and ranks related documentation.

These are manual, text-only evaluations. No automatic ingestion, image analysis, background monitoring, cross-repository matching or changes to published results are enabled. The standalone shadow command never feeds the planner or approval path. Keep private data out of live trials until retention and destination requirements have been checked.

## Compare on synthetic cases

```sh
node scripts/bench-shadow.ts
node scripts/bench-shadow.ts jev
node scripts/bench-shadow.ts flash
node scripts/bench-shadow.ts luna
```

The default runs existing intake rules offline. Each named run makes up to 12 billable requests. Compare correct and missed answers alongside unsupported questions, abstentions, failed requests and median and 95th-percentile latency. Failed requests count as abstentions. Cost estimates use successful calls only, uncached standard rates and peak Flash pricing. Check [TypeSafe](https://typesafe.ai/pricing), [DeepSeek](https://api-docs.deepseek.com/quick_start/pricing/) and [OpenAI](https://developers.openai.com/api/docs/models/gpt-6-luna) before budgeting. This small smoke suite cannot establish production accuracy or savings.

## Routing program and acceptance criteria

Use these gates to evaluate each installation. The implementation and remaining evaluation work are described below. Roll out per installation after offline replay and a synthetic pilot. Keep existing named routes available for rollback.

| Phase                          | Tasks                                                                                                      | Acceptance gate                                                                                     |
| ------------------------------ | ---------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| 1. Common policy               | Normalize task signals, filter approved profiles, rank scenarios and report decisions                      | CLI and GitHub Actions fixtures agree on eligibility, ranking and call ceilings                     |
| 2. Capability and availability | Track model identity, context, prices, latency, cooldowns and subscription reserves                        | Exclude incapable or unhealthy candidates without crossing tenant or credential boundaries          |
| 3. Local profiling             | Route obvious cases offline, compare PandaOrchestrator with rules and optional Jev                         | Measure errors, time, model provenance and runtime compatibility before enabling a learned profiler |
| 4. Recovery                    | Separate outages from invalid output and failed verification, reserve each attempt and checkpoint progress | No unapproved fallback, repeated patch or budget overrun                                            |
| 5. Teams                       | Scope specialist roles, diversify councils, reconcile evidence and arbitrate disagreement                  | Duplicate models count once for diversity, invalid evidence cannot publish                          |
| 6. Workflow integration        | Exercise triage, QA, exploration, drafting, repair, CI, maintenance, feedback and releases                 | No policy expansion, automatic writes or bypass of verification                                     |
| 7. Operator controls           | Simulate routes and expose model inventory, choices, cost and incident history                             | No live calls during simulation, no raw prompts or credentials in traces                            |
| 8. Evaluation                  | Replay synthetic workloads and compare shadow recommendations and verified outcomes                        | Track first-pass success, false positives, cost per success and latency by tenant and task          |
| 9. Implementation workers      | Isolate independent edits, checkpoint results, validate paths and combine in the parent                    | Reject overlapping paths, stale revisions and failed checks, leave no worker checkout behind        |

### Configure and verify routing

Use this optional fragment at the root of a local router, in GitHub Actions orchestration or inside gateway `routing`. Profile names must exist. Replace task names with the gateway job kinds for gateway use.

```json
{
  "cards": {
    "default": {
      "tasks": ["review", "ci"],
      "maxBytes": 64000,
      "role": "compatibility",
      "quality": 80,
      "latencyMs": 800,
      "cost": 120
    }
  }
}
```

Task and size limits filter local choices and GitHub Actions adaptive menus before inference. Fixed GitHub Actions commands remain separate grants. The gateway includes prompt overhead in its byte estimate. Cost is an integer relative weight per call. Quality ranges from 0 to 100. These hints influence ranking and never grant budget. Councils favor distinct model IDs within a scenario kind and retain the highest severity and attribution when evidence, suggestions and replacements match at the same location. Teams use their lead for synthesis. Worker roles are explorer, architect, implementer, debugger, tests, compatibility, security, documentation, critic and verifier.

For local and GitHub Actions adaptive review, optionally add
`"reviewAreas": ["documentation", "tests"]` to a profile card. Omission
allows all areas. Every planner and every member of an eligible scenario,
including recovery, must cover all selected paths. A mixed change needs an
eligible generalist or a profile covering the combination. Classification
uses the first matching path category in this order.

1. `security` covers names containing terms such as auth, permission or token.
2. `dependencies` covers common manifests and lockfiles.
3. `tests` covers test directories and test or spec suffixes.
4. `documentation` covers Markdown and reStructuredText.
5. `infrastructure` covers Dockerfiles, YAML, Terraform, TOML and JSON.
6. `source` covers other paths.

These hints guide selection only. Paths are untrusted and cannot authorize
data sharing. Fixed commands retain their existing grants. Gateway cards
use job kinds and reject `reviewAreas`.

The gateway dashboard counts seven days of nonpending calls per tenant,
task and model. It shows refusals, access denials, unclassified failures
and fallback responses alongside job completion and cost. A fallback
response can still fail verification. The counters do not influence routing.

Set `recovery` in the local router or on a balanced or quality router in GitHub Actions to an approved solo scenario name. A transient planner failure, timeout or invalid decision can switch once to that eligible scenario. Planner credential failures stop. In an approval gateway with revisions enabled, set `repairProfile` to a different approved profile to handle rejected patches within the revision budget. This option excludes draft reviewers and draft workers.

On GitHub Actions, [blocked requests](review.md#when-a-reviewer-declines) stop recovery. For other eligible failures, a solo reviewer can also switch once to the configured
recovery scenario if it differs from the failed scenario, its credentials and
input limits allow the review, and the router budget has room. Use a separately
approved provider and credential for recovery from a provider-wide outage.
Network failures, empty or malformed provider envelopes and incorrectly
formatted findings can use the backup. This includes arrays, null, numbers,
booleans and a bare findings object missing its array or closing delimiters.
HexyBot never publishes reconstructed data. JSON strings receive the same
human handoff as unrecognized prose. A Markdown code fence or the exact
prefix “Here is the review” followed by a colon must enclose or precede
a complete findings object. Other prose, including a refusal quoting the
findings format, stops recovery. Access denials and explicit refusals also stop.
A transient HTTP server failure or HTTP timeout allows one transport retry
within the original request deadline. HTTP 429 does not retry on the same
request. The router call budget counts model steps, including the recovery
step, while a transport retry can add one HTTP request to a step. The hosted
review may also use this approved solo route for [large diff batches](review.md#scope-and-failure-behavior).

For Pi API-key reviews, the Action uses the HTTP status to decide whether
to retry. It discards provider error bodies. If a tool has already run,
a later HTTP failure stops that request to avoid replaying the tool.
Pi output marked as truncated is discarded even when it looks like valid
JSON. An adaptive solo review or batch can use the same [bounded recovery
rules](review.md#scope-and-failure-behavior) as the other providers.
The gateway has separate [quota and retry handling](providers.md#recover-from-errors).

For independent approval drafts, set `draftWorkers` to one or two other profiles and `draftPartitions` to disjoint path lists in lead then worker order, for example `[["src/a.ts"],["src/b.ts"]]`. Cover all approved paths exactly once. Use existing files only, without extra context, knowledge, exploration, revisions, reviewers or workflows. Each worker receives a separate file snapshot and proposes full replacements. The parent checks original blobs and ownership, combines edits and runs normal validation and publication checks. Valid worker responses up to 16 KiB can resume on identical input. Workers receive no Git checkout.

### Escalate verified drafts in the approval gateway

Use this policy fragment with three already authorized profiles. Put the least expensive suitable profile first and choose the repair order explicitly. Each destination can receive the task and a rejected patch. Confirm the providers and their data policies before enabling this.

```json
{
  "routes": { "draft": "default" },
  "revisions": 2,
  "repairLadder": ["pro", "expert"],
  "routing": { "learn": true }
}
```

Supply one distinct provider/model pair per step including the initial draft. The ladder must contain exactly one or two names matching `revisions`. It excludes backup models and fallback lists for those profiles, `repairProfile`, workers, reviewers and fixed security repairs. Draft and follow-up repair workflows in GitHub Actions reject gateway-only repair settings. For a single reusable repair profile with ordinary capacity routing, keep `repairProfile`. Its approved fallbacks can select the original model.

Only a verifier regression or an explicitly enabled build repair advances the ladder. If a repair reproduces a tree already rejected in this run, the ladder stops before another check or escalation. The repeated proposal consumes a model call but receives no new verifier verdict. Infrastructure failures stop that run. Each call still needs current authorization, capacity, daily call budget and any configured spending allowance. Set `maxCalls` high enough for intake, exploration and repairs. A saved candidate retains its step on retry. An explicit restart discards the checkpoint. Failed requests before a candidate is saved may incur charges again under the normal retry policy.

Back up the gateway database and stop older workers before upgrading. Opening the database migrates it to version 4 with nullable response IDs. Older workers cannot open it. Restore the backup to downgrade.

With `routing.learn` enabled, the gateway dashboard shows checked solo draft candidates by actual model, tenant and current policy revision. A passing candidate credits its own response. A verifier regression counts against that response even if the next repair succeeds. A saved solo candidate retains its original response ID and receives at most one verdict across retries. Older checkpoints without an ID, infrastructure errors, build diagnostics, reviewer votes and team responses supply no labels. The draft ranking uses the latest 30 labeled attempts per model, starting at 0.80 and switching to (passes + 4) / (samples + 5) after five samples. This estimate affects eligible choices only and cannot reorder a pinned ladder. Check coverage still determines what a pass means.

### Evaluate before rollout

Run `node scripts/bench-router.ts` to replay synthetic examples without credentials. Worker calls are projections. Local planned runs include an offline auto recommendation in `shadow`. Compare it with the actual selection. The authenticated gateway dashboard shows profile settings, recent attempts, smoothed successful call duration and seven-day completion and estimated cost by model and task. A job can count toward multiple models. A first attempt refers to a queue attempt and can include repair calls. Completion does not prove correctness. Other task kinds still use tenant-local completion history when learning is enabled.

For the optional offline comparison, use [PandaOrchestrator at the evaluated revision](https://github.com/aicodeking/PandaOrchestrator/tree/83e408c794ef1d09b6d13b6ad8734e984f552402) and a separate Python 3.12 environment with numpy 2.5.5, onnxruntime 1.32.0 and tokenizers 0.22.2. Run `node scripts/bench-router.ts /path/to/venv/bin/python /path/to/PandaOrchestrator/artifacts/panda-router-v4`. The script checks artifact hashes. Category matches and scenario matches measure different decisions. Neither result establishes production quality.

The replay covers 114 synthetic cases across nine tasks. It reports projected worker calls, routing mismatches, category matches, agreement with the difficulty mapping, sensitive changes suggested for solo review and latency. Per-case timings exclude model startup. Total elapsed time includes the helper process.

To compare one local route, set absolute paths to a trusted interpreter and the pinned artifacts. Keep the bundled CLI and its sibling scripts directory together.

```sh
export HEXYBOT_PANDA_PYTHON=/path/to/venv/bin/python
export HEXYBOT_PANDA_ARTIFACTS=/path/to/PandaOrchestrator/artifacts/panda-router-v4
node dist/cli.js route auto examples/router.json issue examples/shadow.json --dry-run --panda
```

The optional `panda` field reports category, expected difficulty and a proposed mapping to solo below 4, council from 4 to below 7 and team from 7. These thresholds are experimental. The field cannot affect routing, budgets or publication. Omit `--dry-run` only for an authorized live route with a trusted configuration. On a dry run, Panda profiles the input before the CLI prints the preview. On a live run, it profiles only after dispatch succeeds. Missing configuration, invalid output, hash mismatch or a five-second timeout returns an unavailable flag. Omit `--panda` to disable it.

The local helper receives a title and up to 1,200 body characters or staged review risk, file count and size. It excludes candidates, raw diffs and paths. It uses isolated Python with an empty environment, checks the three artifacts and truncates to 512 tokens. No Panda server or outcome database is used. Keep the interpreter and helper trusted, as local isolation does not sandbox arbitrary executables.

Proposed rollout gates include collecting independently verified fixes, human-confirmed false positives and representative cost and latency samples before promoting a learned profiler or changing defaults. Do not infer these labels from a successful model response. Roll back by removing optional settings and restoring the previous named routes.
