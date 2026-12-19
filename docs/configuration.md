# Installation, settings and autonomy

This is a proposal for a shared settings format. The current CLI does not read these JSON profiles. For working settings, see [review variables and secrets](review.md#install-in-a-github-repository), [organization policy](authority.md), [model profiles](orchestration.md) or the [gateway installation file](gateway.md#connect-a-repository).

The [compliance section](compliance.md) is implemented independently of the rest of this proposed profile.

## Installation paths

1. **Local.** Run `hexybot init --local`. Select a provider profile or an existing approved agent, review the destination, run `hexybot doctor --offline`, then `hexybot review --staged --dry-run`. Enable a synthetic connectivity check explicitly. Show how to revoke a login. No GitHub account needed for local diffs.
2. **GitHub Actions.** Run `hexybot init --github --preset reviewer` to generate a PR containing `.github/workflows/hexybot.yml` and `.hexybot/config.json`. Resolve a verified release to its full SHA, preview job permissions and secret names, and stop for workflow review. Add credentials in the repository or organization’s own environment. Run a fixture-only workflow before enabling paid requests. A GitHub-only installer should offer the same files for manual copy.
3. **Organization.** Store a reviewed policy revision outside child repos. Pin it in the trusted workflow or serve it from a broker authenticated to the installation. Restrict secret distribution by repository and environment. Select permitted repositories, identities, data destinations and budgets. Roll out progressively, with an opt-out and a global stop control.
4. **App.** Install a self-hosted App on selected repositories. Authorize read access first. Request separate grants for comments, draft branches and optional checks when enabled. Map external workspace IDs and principals explicitly. Test revocation before live work.

Keep setup to one runner choice. Default to GitHub-hosted Linux. For trusted private jobs, accept the label of an [existing runner](vps.md). Provisioning and cloud credentials stay with the operator. A model or agent selection never changes the execution host.

A public release is shared code. Each installation supplies its own identities and model billing. Do not collect keys in HexyBot’s public repository. A GitHub organization name is not an authenticated principal.

## Resolution rules

Apply release constraints → installation policy → repository restrictions from the protected base → task overrides → invocation preferences. An administrator grants capabilities at the installation layer. Every lower layer can remove grants. Intersect allowlists, union denials, take the lowest limit and choose the least permissive applicable mode. Resolve model and destination names against installed profiles only. Treat unknown fields, duplicate keys, unsupported versions, missing required policy and incompatible settings as errors. Never silently fall back to another provider or permission set.

For local runs, use user settings outside the checkout and optional committed project guidance from trusted HEAD. For GitHub, hash the exact policy bytes and trusted revisions. Treat `AGENTS.md` as guidance only. Reject project-supplied binaries, shell strings, URLs, credentials, arbitrary MCP commands and authorization expressions.

### Proposed organization profile

The IDs, profile names and limits are illustrative. The reviewer is ready for a dry run. Draft permissions in this example are reserved for specific tasks after their release gates pass.

```json
{
  "version": 1,
  "enabled": true,
  "preset": "maintainer",
  "access": {
    "repositoryIds": ["12001", "12002"],
    "actorIds": ["3001", "3002"],
    "minimumRole": "write",
    "forks": "deny",
    "scheduledTasks": ["upstream.scan", "dependencies.triage"]
  },
  "routes": {
    "reviewer": {
      "engine": "pi",
      "provider": "command-code",
      "model": "approved-review-model",
      "credentialRef": "review-key"
    },
    "builder": { "engine": "acp", "agentRef": "approved-opencode" }
  },
  "tasks": {
    "review": { "mode": "suggest", "route": "reviewer", "triggers": ["command"] },
    "upstream.scan": { "mode": "suggest", "route": "reviewer", "triggers": ["schedule"] },
    "dependencies.triage": { "mode": "suggest", "route": "reviewer", "triggers": ["schedule"] },
    "fix": {
      "mode": "draft",
      "route": "builder",
      "triggers": ["command"],
      "checks": ["unit", "typecheck"]
    }
  },
  "limits": {
    "parallelJobs": 2,
    "maxMinutes": 15,
    "maxTurns": 8,
    "maxRepairAttempts": 2,
    "maxInputTokens": 32000,
    "maxOutputTokens": 4000,
    "maxToolCalls": 20,
    "maxCostUsd": 2,
    "dailyCostUsd": 20,
    "maxDelegations": 1
  },
  "patch": {
    "allowed": ["src/**", "tests/**"],
    "denied": [".github/**", ".hexybot/**", "infra/**"],
    "maxFiles": 8,
    "maxChangedLines": 300,
    "deletes": false,
    "draftOnly": true
  },
  "review": { "maxFiles": 20, "maxInputBytes": 65536, "maxFindings": 5, "style": "summary" },
  "context": {
    "targetedReads": true,
    "duplicateWindow": 16,
    "repeatSearchLimit": 3,
    "compactOutput": true,
    "rtk": "auto",
    "pxpipe": "off",
    "leanCode": true,
    "internalStyle": "concise",
    "publicStyle": "plain",
    "map": { "provider": "gortex", "mode": "auto", "cache": "off" }
  },
  "tools": { "mcpProfiles": [], "allowShell": false, "allowSubdelegation": false },
  "decisions": { "channel": "origin", "remindAfterHours": 24, "expireAfterHours": 72 },
  "notifications": [
    { "events": ["needs_input", "failed"], "destinationRef": "engineering", "detail": "link" }
  ],
  "state": { "storeRef": "private-ledger", "retentionDays": 14, "saveTranscripts": false }
}
```

The deployment binds `review-key` to an environment secret, `approved-opencode` to an immutable runner profile, `unit` and `typecheck` to fixed verifier definitions, and `engineering` to a configured destination. No values are interpolated from tickets. A spending cap requires enforceable metering or reservation of a documented maximum. Disable a route that cannot honor it. A subscription is still subject to time and quota limits.

### Proposed repository override

```json
{
  "version": 1,
  "tasks": { "fix": { "mode": "suggest" } },
  "review": { "exclude": ["vendor/**", "generated/**"], "maxFindings": 3 },
  "limits": { "maxMinutes": 8 },
  "context": { "rtk": "off", "map": { "mode": "off" } }
}
```

The example removes branch creation for fixes, reduces runtime, and turns off two optimizations. An attempt to add an agent, raise spend or change a destination fails validation.

## Settings reference

- [Issues and trackers](issues.md) defines one authoritative tracker per item, component owners, automatic rules and approval commands. Tracker profiles support GitHub, Linear, It’s a Plan, Trello and custom connectors.
- [Runner selection](runners.md) separates trusted Linux labels, isolated verification pools and minute ceilings. Only installation administrators can select runner profiles.
- [Automation examples](examples.md) illustrate discussion-only, owner-approved and automatic modes.

Generate JSON Schema, editor hints, migration notes and help from one typed definition. Every option declares its owner, default, range, sensitivity, introduction version and effect on cache keys. Future task sections must remain disabled until their release gate passes.

| Group               | Controls and initial behavior                                                                                                                                                                      |
| ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Identity and access | Immutable installation, repository, user and team IDs. Live membership, minimum role, event allowlist, bot identities, fork mode and deny lists. Default deny until configured.                    |
| Triggering          | Exact command prefix, label IDs, approved base branches, schedule and timezone, workflow IDs, debounce, retry window, cooldown, draft PR handling and kill switch. Command only initially.         |
| Tasks               | Enabled tasks, per-task mode, route, cost, test plan, required evidence, paths, event types, failure policy, approval scope and maximum concurrent attempts. Unknown tasks disabled.               |
| Models              | Engine and version, provider, model ID, region, reasoning level, maximum tokens, context class, retention requirements, quotas and explicit fallback order. No fallback by default.                |
| Agents              | Digest-pinned executable, fixed arguments, workspace policy, allowed environment names, capability profile, egress, cancellation deadline, delegation depth and max children. External agents off. |
| Source              | Allowed repository IDs and refs, comparison base, history depth, submodule policy, sensitive path filters, generated files and data classification. No cross-repo scope by default.                |
| Review              | Summary, inline or both, severity threshold, deterministic checks, SARIF input, test suggestions, max findings, partial behavior, duplicate window and optional advisory check.                    |
| Upstream            | Named source, tracked ref, last reviewed commit, allowed licenses, exclusions, local invariants, path hints, scan frequency and per-scan PR limit. Scans require explicit registration.            |
| Dependencies and CI | Ecosystem and workflow allowlists, ignored updates, major-version handling, allowed lockfiles, retryable signatures, baseline tests, advisory sources and private reporting destination.           |
| Verification        | Runner image digest, named commands with fixed argv, runtime, memory, network and disk caps, required checks, baseline comparison, flaky-test retries, evidence retention and failure handling.    |
| Writes              | Allowed paths, branch prefix, file/line limits, generated files, binary and deletion rules, signed commits where required, mandatory review, draft status and permitted update targets.            |
| Context             | Exact ranges, graph backend, cache scope, read budgets, duplicate detection, output filters, verbatim exceptions, summaries, image routing and measured savings.                                   |
| Tools               | Approved MCP profiles, server and schema digest, method allowlist, resource scope, max result size, query time range, redaction and per-task call limit. No ambient discovery.                     |
| Questions           | Authorized roles, origin or private channel, escalation group, reminder, expiration, maximum unresolved questions and allowed actions on timeout. Default stop.                                    |
| Notifications       | Event filters, severity, channel mapping, quiet hours, digest interval, privacy template, rate limit, retries and signing credential reference. External sends off.                                |
| State and privacy   | Storage location, encryption, classification, TTL, redaction, regional restrictions, deletion, audit audience and opt-in metrics. No transcript or cross-tenant learning by default.               |
| Operations          | Worker capacity, per-repo lock, budget reset time, retry/backoff, queue TTL, cancellation, health checks, release pin, compatibility policy and rollback.                                          |

## Autonomy

Choose a mode per task. A prompt can request a lower mode. Switching to a higher one requires an authenticated policy change or a permitted, single-use approval.

| Mode     | Autonomous work                                                                                | Maximum side effect                                            |
| -------- | ---------------------------------------------------------------------------------------------- | -------------------------------------------------------------- |
| observe  | Read permitted data and analyze                                                                | Local or restricted job report                                 |
| suggest  | Investigate, evaluate options, run approved isolated checks                                    | Advisory reply to an authorized audience                       |
| draft    | Plan, patch, test, repair within limits                                                        | New bot branch and one draft PR                                |
| maintain | Start scheduled work, deduplicate, retry transient failures, refresh eligible bot-owned drafts | Updates to unchanged bot-owned branches under a standing grant |

Resolve each action independently. Explicit deny wins. Otherwise require a matching grant, current identities, permitted resources, remaining budget and required verification. If the operation is forbidden, explain the block. If approval is allowed, ask once. Never have the model decide whether its own action is safe. Human guidance cannot override a hard denial.

**Suggested defaults** — Start with `review=suggest` by command and other tasks off. A team can enable scheduled dependency triage, CI diagnosis and upstream reports, then authorize tested low-risk fixes in `draft`. Reserve `maintain` for proven tasks. Leave merges, deployments, production mutations, access changes, billing, destructive data changes and edits to the bot’s own permissions outside the first releases.

Learn from [Goose permission modes](https://goose-docs.ai/docs/guides/managing-tools/goose-permissions/) and [reusable recipes](https://goose-docs.ai/docs/guides/recipes/session-recipes/). Use declarative task definitions with inputs, allowed tools, test plans and stop conditions. Borrow the [Copilot draft PR workflow](https://docs.github.com/en/copilot/how-tos/copilot-on-github/use-copilot-agents/kick-off-a-task) so a maintainer can steer work where the diff is visible.

## Operator experience

- `hexybot config validate` checks schemas, event compatibility, availability of profiles and secrets by name, and unsupported capabilities. Never reveal secret contents.
- `hexybot config explain --task fix` shows each effective value, its source, removed grants, cost ceiling and approval requirements. Include a redacted policy diff on upgrades.
- `hexybot simulate --event fixtures/blocked-update.json` prints the exact jobs, allowed effects, destinations and denials with all side effects disabled.
- `hexybot doctor` checks model access only on explicit request, agent capabilities, sandbox readiness, repository access, output destination reachability and cache policy. Do not post test messages without an explicit send.
- `hexybot pause`, `resume`, `cancel`, `retry-notification`, `state purge` and `uninstall` operate within the caller’s verified scope. Uninstall disables triggers, drains leases, removes secrets and explains how to revoke provider tokens.
