# Adaptive model routing

Try multiple providers on staged changes, GitHub pull requests or a local advisory task. Existing routes stay unchanged until configured. A planner can select one operator-defined scenario. It cannot create profiles, execute tools, authorize work or publish results.

## Private subscriptions and Jev

Set `codexModel` to an installed Codex model ID in a trusted local router file to add the reserved profile `codex`. Use it as planner, direct model or scenario member with your [local login](codex.md). The CLI checks login status before offering it. Hosted profiles do not accept subscription credentials.

Set `jev` to `true` in a local router file or an individual hosted router and supply `TYPESAFE_API_KEY` to opt into classification. This reserves one call within the adaptive budget even if classification is skipped. Preview and reported call counts include that reservation. Direct modes skip classification. Jev receives filtered review files without caller history, or the advisory title, body and candidates. The planner gets the original input plus validated choices at confidence 0.7 or higher. Missing keys, rejected input, malformed answers and timeouts after three seconds leave planning unchanged. HexyBot emits a sanitized warning on standard error or a GitHub Actions warning annotation. HTTP 402 and recognized quota codes report exhaustion separately from rate limiting. There is no retry or additional provider. The next task tries Jev again. Jev cannot select a scenario.

In this repository, `HEXYBOT_REVIEW_REPOSITORIES` accepts the same owner/repository ID pairs as `HEXYBOT_REPOSITORIES` for reviews only. Set `HEXYBOT_REVIEW_ROUTING` to a JSON object with `provider`, `model`, `profiles` and `orchestration` to override shared settings in the review workflow. For a public organization policy, set `HEXYBOT_PUBLIC_POLICY` to `true` to read it with the job token when no dedicated policy secret exists. Keep the council in `HEXYBOT_COUNCIL`. Supply Jev only to the reason step. Automatic reviews also require `HEXYBOT_AUTO_REVIEW` set to `ready` or `all`.

## Choose a mode

Copy the [example router](../examples/router.json) to a trusted location outside the checkout before using real credentials. Review every destination. An untrusted configuration could send data or a provider key to the wrong service. Remove any profiles and scenarios you do not authorize for this repository. Use separate configurations and keys for different tenants and audiences.

- `single` calls the configured single profile once.
- `speed` calls the speed profile once, skipping planning. Both direct modes use Flash in the example. Set the profiles independently to choose different models.
- `balanced` asks the planner to prefer fewer calls and allows up to four calls including planning.
- `quality` asks the planner to prioritize correctness and allows up to five calls including planning.

The example uses DeepSeek Flash through Pi as planner. Set `planner` to `pro` or another named profile to change it. The default key is `HEXYBOT_MODEL_KEY`. The example shares it with DeepSeek Pro. The optional OpenAI profile uses `HEXYBOT_MODEL_KEY_FAST`. Use [supported API profiles](providers.md). Installed Pi model IDs are available with `node dist/cli.js models pi/deepseek`.

Preview the menu offline after building with [Node 24](review.md#build-once).

```sh
node dist/cli.js route balanced examples/router.json --staged --dry-run
node dist/cli.js route quality examples/router.json issue examples/shadow.json --dry-run
```

Dry runs show the configured menu without checking credentials. For a live call, use the trusted configuration and omit `--dry-run`. Live adaptive modes filter scenarios by key presence and the lower of the mode limit and `maxCalls`. A key's presence does not guarantee model access. The planner receives all eligible options, their purpose and the full selected task input. Every chosen member receives the task input. Treat every eligible provider as a possible data destination. Scope the menu accordingly. A call cap limits model invocations, not dollars or tokens.

A solo scenario uses one worker call. A council runs two or three independent calls in parallel. A team lead assigns work, one or two specialists answer in parallel and the lead synthesizes their notes. Add one planner call in adaptive modes. Invalid choices, timeouts and malformed results stop the run. There is no implicit fallback. Output includes the selected scenario, members, planner and call count.

Staged reviews use the existing filtered snapshot and finding validation. Other tasks produce local advisory text. Councils return separate opinions in member order. Teams return one synthesis. A draft task produces a proposed plan only. Use the existing [verified draft workflow](drafts.md) for approved changes.

## GitHub-hosted review routing

The [hosted example](../examples/hosted-router.json) keeps ordinary reviews and PR handling on DeepSeek Flash. It adds two optional review commands. Use an Action revision containing the router and pin all review steps and the Pi source checkout to the same revision. A pinned older Action cannot read the new settings. Check other workflows that share the orchestration variable before enabling it.

```sh
node dist/cli.js orchestration examples/hosted-router.json --github
```

This prints repository variable assignments for inspection. It makes no changes to GitHub. Supply the DeepSeek key as `HEXYBOT_MODEL_KEY` in the reason environment. The optional OpenAI worker uses `HEXYBOT_MODEL_KEY_FAST`. Remove that profile and the extended team if this destination is outside the repository's policy.

- `@hexybot review balanced` lets Flash choose Flash, Pro, their independent council or a Pro-led team. The budget includes planning and allows at most four calls.
- `@hexybot review quality` also allows a five-call team with Pro leading Flash and Luna.
- `@hexybot review default` goes directly to the base profile. Choose another named profile to skip planning with that model.

Each entry under `HEXYBOT_ORCHESTRATION.routers` specifies a mode, planner profile, maximum call count and list of existing profiles, teams or the configured council. Entries cannot reference another router. Set `routes.review` or `routes.handle` to a router name to use it for ordinary reviews or PR handling. The review route also applies to automatic reviews when enabled. Issue triage and draft execution remain separate.

Preparation selects the planner and the union of eligible worker credentials. Only the reason job needs model keys. It drops choices with missing worker credentials before planning. A missing planner key, empty menu, invalid selection or failed worker stops the review. The filtered patch goes to the planner and selected reviewers. No model runs on an empty patch or when the built-in runtime compatibility check supplies the answer.

Publication rechecks authorization, revision, effective routing policy, scenario membership and finding locations. The comment names the selected route. To roll back, remove the router entries and restore fixed routes. The local and hosted configuration formats differ because hosted choices refer to the existing [named teams and profiles](orchestration.md#named-teams-and-task-routing).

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
