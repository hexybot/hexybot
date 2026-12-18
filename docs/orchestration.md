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

Create each named secret in Actions. The supplied workflow explicitly allows the default key and suffixes `_DEEP`, `_FAST` and `_SECONDARY`. For another name extend both static selectors in the reason job. Unknown names receive no credential. A maintainer can post `/hexybot review deep` to request that profile on an eligible PR. HexyBot checks authorization before handing off to the job that receives the selected key. An unknown profile fails before inference. The default remains a single model call.

For the [GitHub App](gateway.md), put the same named entries under `profiles` in the policy. Set `"routes": {"triage": "default", "draft": "deep"}` to choose a profile for each stage. Inject named keys as environment variables with their configured names. Default App profiles still read `CMD_API_KEY` or `OPENAI_API_KEY`. Profile changes that affect active routes change the policy revision.

## Resume a draft or start over

HexyBot saves a validated draft patch before verification. A retry reuses it when the task inputs, pinned base and policy still match. The worker checks current authorization and runs verification again. Transient HTTP failures such as rate limits or provider outages get delayed retries within `maxAttempts`. Each new model call reserves budget. A cached patch needs no new inference.

```sh
node dist/cli.js admin retry policy.json tasks.sqlite TASK_ID
node dist/cli.js admin restart policy.json tasks.sqlite TASK_ID
```

`retry` resumes a failed task with its checkpoint. `restart` clears the selected failed draft’s checkpoint and starts a fresh attempt sequence under the same approval and daily budget. It is available before branch publication is attempted. If publication may already have happened, use `retry` to reconcile the task branch and PR. Checkpoints can contain source. Keep the SQLite database private and include it in your retention policy.

Provider API calls produce one response per request. If one stops halfway through generation, the worker can reuse only a previously validated checkpoint. The current ACP integration starts a fresh agent session for each local review.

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
selected credentials. Use profiles whose providers are authorized to receive
the same code. A shared model with different briefs gives two perspectives
but does not provide model diversity. A missing key stops dispatch. An empty
snapshot costs nothing. Each nonempty review uses one call per profile with
no automatic retries. Requesting a new council repeats those calls.

The publisher rechecks the PR and every changed-line anchor. It combines
identical path, line and title matches, shows each reported severity and
keeps the highest-severity explanation. Different titles remain separate.
The comment shows up to ten findings. Invalid or oversized reports stop the
run. Silence from a reviewer does not count as approval. The council cannot
merge or publish a patch.

## Implementation workers under consideration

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

Set `HEXYBOT_PI_API_KEY` for local review and default gateway routes. Hosted
review profiles use their named Actions secrets. Hosted drafts use the separate
`HEXYBOT_DRAFT_MODEL_KEY`. Each call uses the selected key and static chat model.
This API-key path covers Anthropic, Google, OpenRouter, DeepSeek, Z.AI and the
other integrations listed in the [installation schema](../schema/installation.json).
Codex device login remains a separate local option. Providers that need ambient
cloud credentials, local accounts or runtime model discovery require a separate
integration. Exact available models come from the pinned SDK catalog.
