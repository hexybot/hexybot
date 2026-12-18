# Runtime, agents and context costs

All adapters below are candidates. Documentation establishes an integration path. Certification requires a pinned version, a real fixture run, cancellation, authentication, quota and isolation tests. No provider has been certified in Hexybot yet.

## One task, two ways to execute it

**Direct model.** Hexybot controls the Pi session, tool list, context, usage and verification. Prefer this route for repeatable reviews, classification, constrained edits and installations that need detailed cost accounting.

**External agent.** Hexybot gives an installed coding agent a bounded goal and isolated working copy via the Agent Client Protocol (ACP). Useful for complex fixes that benefit from an existing coding environment. The external agent owns its internal model loop. The Hexybot host still controls inputs, access, deadlines, evidence and publication.

The router evaluates approved engine and model combinations, data region and sensitivity, supported tools, compute budget and availability. A local-only request can never fall back to a remote provider. No parallel model calls, silent paid fallback or recursion by default. A retry consumes the original task’s budget.

### Direct routes and credentials

| Route | Setup to implement | Guardrail |
| --- | --- | --- |
| Codex account via Pi | Use [Pi’s provider login](https://docs.pi.dev/latest/providers), currently `/login openai-codex`. Select an explicitly authorized local profile. Test token refresh, logout and expired sessions. | Do not scrape another CLI’s auth file. A native Codex agent can use its own login separately. |
| OpenAI API | Configure an installation-specific project key for CI. See [Codex authentication](https://developers.openai.com/codex/auth/) and [automation guidance](https://developers.openai.com/codex/noninteractive/). | Prefer service credentials for shared automation. A personal subscription must stay on its owner’s approved runner with matching terms. |
| Command Code | Use the [official Pi provider](https://github.com/CommandCodeAI/pi-commandcode-provider) with `CMD_API_KEY` or the [Provider API](https://commandcode.ai/docs/provider). Send the required conversation session header and a stable opaque ID per task. | Verify model availability and account entitlement. Restrict endpoint overrides, model discovery and retention choices to installation policy. Test catalog failures offline. |
| Z.AI GLM Coding Plan | Pi lists `ZAI_API_KEY` for global and `ZAI_CODING_CN_API_KEY` for China. Model the plan as a distinct route from metered Z.AI API access. Check [supported tools](https://docs.z.ai/devpack/tool/others) and [plan constraints](https://docs.z.ai/devpack/faq). | Explicit region and entitlement. Verify whether the chosen harness and unattended use are covered. Never switch to paid API usage when subscription quota runs out. |
| DeepSeek, Anthropic, Gemini, local or compatible endpoints | Register a supported [Pi provider](https://docs.pi.dev/latest/providers) or reviewed [model configuration](https://docs.pi.dev/latest/models-configuration). | Explicit endpoint, credential type, tool and structured-output tests. Reject a route whose capabilities do not meet the task. |

Implement an interactive local auth wizard with provider-specific instructions, masked status, profile selection, reauthentication and revocation. Use a private credential store scoped to one identity. For hosted CI use named environment secrets or a short-lived broker. Never upload a home directory, refresh token or session file as an artifact. A distinct credential reference is required per trust domain.

### ACP compatibility targets

| Agent | Candidate entry point | Certification focus |
| --- | --- | --- |
| [Antigravity](https://antigravity.google/docs/cli/acp/) | `agy acp` | Personal login isolation, workspace trust, inherited hooks and subprocess cancellation |
| [Command Code](https://commandcode.ai/docs/acp) | `cmd acp` | One project per process, permissions, no ambient MCP servers |
| [OpenCode](https://opencode.ai/docs/acp/) | `opencode acp` | Explicit configuration directory, provider access, child process cleanup |
| [Codex](https://github.com/agentclientprotocol/codex-acp) | Reviewed Codex ACP adapter | Adapter and CLI compatibility, sandbox settings, account scope |
| [Claude Code](https://github.com/agentclientprotocol/claude-agent-acp) | Claude Agent SDK ACP adapter | Confirm differences from the interactive CLI, tool permissions, settings and billing |
| [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/acp/README.md) | Harness ACP server package | Verify executable against the pinned release, protocol version and unattended tool behavior |
| Other agents | Administrator-installed ACP profile or typed native adapter | Same test suite. No commands downloaded or supplied by the issue. |

1. Resolve an administrator-approved executable, digest and fixed arguments. Start a fresh process inside a disposable sandbox with a minimal environment and an isolated home. Mount only approved content. Block host sockets, unrelated credentials, shared profiles, hooks and writable Git remotes. Separate model egress from untrusted test execution.
2. Negotiate [ACP capabilities](https://agentclientprotocol.com/protocol/initialization). Advertise only supported, scoped file or terminal operations. Deny unsupported permission requests. Start a session in the sandbox. Default to no passed MCP servers. Allow only the authorized tool subset.
3. Send acceptance criteria, evidence references, limits and completion format. Collect progress and usage with size bounds. Validate any permission request independently. ACP alone cannot restrain a subprocess that can access the filesystem. Reject agents that cannot run in the required isolation mode.
4. On timeout, cancellation, unexpected output or lost authority, cancel the session and kill the process tree. Capture the actual filesystem diff outside the process. Discard edits to forbidden paths and reject the entire candidate. Never accept an agent’s claim that tests passed as verification.
5. Limit delegation to one child and one writer by default when enabled. A bot can request a specialist only from its installation’s list. Share a redacted task packet, never the parent session. Deduct child cost from the parent. If metering is unavailable, require a bounded account quota or refuse cost-capped work.

## Recommended Pi components

| Decision | Component | Reason |
| --- | --- | --- |
| Core | [Pi SDK](https://docs.pi.dev/latest/sdk) with an [explicit resource loader](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/examples/sdk/12-full-control.ts) | Start reviews with in-memory state, no discovered extensions or project prompts, no shell and no built-in write tools. |
| Core | Hexybot-owned typed context, cost, decision and proposed-edit tools | Make policy checks mandatory outside the LLM. Expose read ranges only to tasks that require them. Keep approval and publication host-side. |
| Conditional | Official Command Code provider | Pin and audit it when enabled. If its behavior cannot be constrained, use the documented HTTP API through a narrow adapter. |
| Conditional | [Pi’s native MCP support](https://docs.pi.dev/latest/mcp) | SDK sessions must load the chosen built-in explicitly. Prefer narrowly wrapped tools. Keep codemode, unrestricted discovery and resource reads off. Do not install a second MCP adapter by default. |
| Conditional | Versioned task skills, verification recipes, framework documentation and symbol search | Install reviewed content from the release or organization. Load relevant material on demand. A skill cannot add a capability. |
| Defer | General shell extensions, auto-installers, recursive subagents, arbitrary web search, persistent raw conversations, UI themes | Broad privileges or limited benefit to unattended work. Reconsider only with evidence and a separate permission test. |

Treat extensions as executable dependencies. Keep an SBOM, review updates, allow emergency disablement and pin hashes. A tool list alone may leave MCP active. Test the exact registered inventory on boot, including indirect access through scripts, tool search, resources and third-party agents. See [Pi security guidance](https://docs.pi.dev/latest/security).

## Token efficiency defaults

The first objective is fewer unnecessary bytes and model calls. Optimize measured cost per correct result, including retries, cached input, reasoning, image billing, output tokens, runner minutes and lost context.

| Control | Proposed default | Behavior and override |
| --- | --- | --- |
| Lean changes | On | Find existing callers, helpers and platform APIs first. Prefer the smallest complete change. Preserve validation, tests, error handling and accessibility. |
| Targeted reads | On | File manifest, symbols and bounded line windows first. Whole text and lockfiles above 64 KiB or dumps above 32 KiB require selection. Reject irrelevant binary reads. |
| Duplicate suppression | On | Cache exact ranges by blob digest for 16 tool calls. After three identical searches return the prior reference and suggest a narrower query. Invalidate on edits, checkout and tool changes. Permit an explicit fresh read. |
| Compact tools | On | Group compiler diagnostics and repeated log lines. Preserve original exit code, failing test names, first causal error, counts and offsets into retained raw output. Summaries never determine pass or fail. |
| [RTK](https://github.com/rtk-ai/rtk) | Auto on certified runners | Use only an approved, pinned binary for supported human-readable commands. No global shell rewrite. Bypass on machine-readable output, diffs used for edits, approval evidence and ambiguous errors. Built-in filters work alone. |
| [Caveman](https://github.com/JuliusBrussee/caveman)-style brevity | Light internal summaries | Keep concise scratch summaries. Preserve exact identifiers, uncertainty, constraints and decisions. Public replies stay readable. Do not overwrite project instructions or send them to a second model for compression. |
| Context retrieval | On locally within a run | Keep long logs in temporary restricted storage and retrieve matching chunks. External context-mode, symbol servers and documentation services require a profile. Disable generic code execution tools. |
| [pxpipe](https://github.com/teamchong/pxpipe) | Experimental, off | After redaction, evaluate large comprehension-only inputs on a qualified vision route. Compare actual image billing to selected text. Re-read exact source for edits and findings. Never use images alone for paths, IDs, line numbers, evidence or approvals. |
| Images | Auto when requested | Crop and scale large screenshots to a legible working size. Retain the original only for the authorized task. No image conversion of secrets. |
| Prefix and schema reuse | On | Stable model, system instructions and tool order per phase. Load only relevant schemas, retain all mandatory constraints. Hash the prompt version. Measure cache hits. |
| Budget and compaction | On | Reserve response and verification budget. At 60% of available context reduce retrieval. At 80% checkpoint facts, decisions, changed files, unresolved items and next step. Restore from exact evidence. Stop before exceeding quota. |
| Batch work and model selection | On within policy | Aggregate independent lookups in deterministic code, pick the smallest qualified route, use higher reasoning for difficult ports. Parallel agents require an explicit budget. |
| Metrics | Local counts on | Record byte counts, model-reported usage, cache hits, wall time and filter fallbacks. Avoid raw values, queries or filenames in telemetry. External reporting off. |

All efficiency controls can be disabled per profile or narrowed for a task. Disabling optimization never removes data limits or safety checks. Compare each optimization against the same fixtures and pinned model. Keep it enabled only when accepted results cost less with no material loss of recall, exact edits, failure visibility or coverage. Never count input bytes as tokens saved.

## Optional Gortex map

Use [Gortex](https://github.com/zzet/gortex) for symbol lookup, callers, dependencies and test candidates when available. A small diff should not pay a cold indexing penalty. An existing fresh local graph is useful immediately. Never auto-track a private checkout, start a shared daemon, or install machine-wide assistant hooks.

**Proposed modes** — `off` uses targeted text search. `auto` queries an already trusted fresh service or a validated map within a short deadline. `build` explicitly permits a clean indexing job. An index is a retrieval aid. Verify claims, line anchors and edits against current Git blobs.

1. Benchmark a clean isolated index on a representative repository. Pin the graph engine, trusted configuration, parsers and ignore rules. Limit the daemon to one repository. No ambient global config, provider access, remote database connectors, enrichment or agent memory. Export only approved file-relative symbol ranges and edges into a versioned Hexybot map. Validate single-repo membership. Never cache a live home directory, SQLite sidecars, raw code, credentials or arbitrary daemon data.
2. Test cross-runner portability before promising native store reuse. Compare cold queries and restored results on a different absolute path with the same tree, then a changed, deleted and renamed symbol. Until a supported restore is verified, query a portable map directly or rebuild. An exported graph is not proof of native database restore.
3. Build only from a trusted default-branch commit. Use an exact immutable key such as `hexy-map-v1-{repoId}-{gitTree}-{engineDigest}-{parserDigest}-{policyDigest}-{platform}`. Validate a signed manifest or trusted external digest, format, size and provenance before use. A checksum stored alongside arbitrary cached bytes does not establish trust. Disable broad prefix restore. Treat cache misses, expiry and corrupt data as routine.
4. On a PR, use the matching base map plus a temporary overlay derived from changed blobs. Invalidate renamed/deleted paths, changed consumers and affected edges. If a reliable overlay is unavailable, search current text. Never save fork or PR-derived data into a trusted cache. Keep upstream and downstream maps separate.
5. [GitHub Actions caches](https://docs.github.com/en/actions/reference/workflows-and-actions/dependency-caching) may be read by fork PRs against the base. Permit only explicitly approved, audience-safe metadata in that cache. Use a private authenticated store for sensitive maps or keep them ephemeral. Restore only into an isolated unprivileged job with no execution from cache. Disable shared storage by default.
6. Measure cold index, restore and query times, cache size, hit rate, P50/P95 latency, model tokens and caller/test recall against exact search. Test ten repeated tasks on small and large repos. Enable caching only where restore plus overlay saves time and no stale references affect the result. Evict stale versions. A map failure must never block a basic review.
