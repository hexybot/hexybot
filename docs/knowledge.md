# Give HexyBot review context

HexyBot can check a patch against library documentation, search results, a team's approved MCP tools and short review skills. This is opt-in. Without a catalog, keys alone cause no lookups. No Pi extension installation is required.

## Start with one library

Set `HEXYBOT_KNOWLEDGE` to the JSON below in trusted operator settings. Replace 12 with the GitHub owner ID and 34 with the repository ID. Set `CONTEXT7_API_KEY` separately. An added React import in repository 34 can now select the approved documentation. Unlisted repositories get nothing.

```json
{
  "ownerId": 12,
  "sources": {
    "react-docs": {
      "kind": "context7",
      "package": "react",
      "library": "/reactjs/react.dev",
      "version": "19",
      "topic": "effect cleanup"
    }
  },
  "defaults": { "docs": "react-docs" },
  "repositories": { "34": {} }
}
```

For a [local review](review.md#build-once), add `"root": "/absolute/path/to/project", "private": true` inside the entry for 34. Run from that exact directory. Local enrollment trusts the operator's directory and visibility settings. Remove the entry before reusing the directory for a different project.

```sh
export HEXYBOT_KNOWLEDGE="$(cat /trusted/config/knowledge.json)"
node "$HEXYBOT" review --staged --dry-run --json
```

Inspect the `knowledge` list of source IDs and kinds alongside the selected patch. This preview makes no provider calls. Run a [live review](review.md#pick-a-provider) only after checking the selection. Reviewers receive any retrieved excerpts, including external agents and participating council or team models. Make sure all are allowed to see that data.

## Share defaults and delegate choices

The [complete example](../examples/knowledge.json) includes three repositories. The organization defines the available sources and assigns one source to each named slot. A repository inherits defaults only after enrollment. Its entry can replace a slot, set it to `null` to remove it, or set `disabled` to true to turn everything off.

- Repository 34 inherits React docs and a lifecycle check. It also uses the team's Notion spec. The operator delegates three optional choices in `allow`.
- Repository 35 removes docs and keeps the check. Repository 36 is disabled.
- To use a local Linear spec in place of Notion and add optional web search, set `HEXYBOT_REPOSITORY_KNOWLEDGE` for repository 34.

```json
{
  "ownerId": 12,
  "repoId": 34,
  "use": { "spec": "project-spec", "search": "release-notes" }
}
```

This second setting can only select delegated source IDs, remove slots or disable the repository. It cannot define tools, secrets, endpoints or skills. The catalog's `deny` list of source kinds wins over every selection. Invalid settings for the active scope stop the run. Repeated IDs count once. Up to 64 sources can be registered and 12 selected per task.

Public reviews need `"public": true` in the repository entry. Only package lookups and skills are eligible there. Use public-safe content only. A private MCP connection requires a private repository even with an explicit selection. Recheck settings after a transfer or visibility change.

## Choose when to look up information

`tasks` defaults to `["review"]`. Add `question` for gateway questions and plans or `work` for owner-requested triage and drafts. Optional `paths` entries match an exact file or a directory prefix ending in a slash. The gateway matches approved context or work paths, so use a path filter for package sources there.

Reviews select package sources from added import or require statements, including subpaths, or added dependency lines in package.json with a matching numeric version prefix. These are hints. They do not resolve a lockfile or establish which version runs in production. A patch can trigger a lookup, but only the configured package, version, topic and library or public repository are sent. Use public package names and topics.

- `context7` queries the [Context7 API](https://context7.com/docs/api-reference/context/get-documentation-context) using `CONTEXT7_API_KEY`. Set `library` to the approved ID. Version requests can return nearby documentation.
- `deepwiki` calls the fixed [DeepWiki MCP](https://docs.devin.ai/work-with-devin/deepwiki-mcp) question tool anonymously. Set `repo` to the upstream public repository.
- `web` searches only the providers specified in the source. It sends no issue, patch, model-generated query or repository credentials. HexyBot never follows returned links.

### Search several providers

Choose `brave` with [BRAVE_SEARCH_API_KEY](https://api-dashboard.search.brave.com/documentation/services/web-search), `tavily` with [TAVILY_API_KEY](https://docs.tavily.com/documentation/api-reference/endpoint/search) or `exa` with [EXA_API_KEY](https://docs.exa.ai/reference/search). The default list is just Brave. The example uses all three in order.

- `fallback` stops at the first usable result. A missing key costs no lookup. A failed request or empty reply does.
- `combine` queries the approved providers in order while budget remains. Reciprocal rank fusion rewards pages that rank highly across providers. The same URL with different fragments counts once. At most three distinct snippets reach reviewers.
- `domains` accepts host names such as `["react.dev"]`. Only HTTPS results on those hosts or their subdomains qualify. The provider still sees the approved query.
- `cacheSeconds` defaults to zero. Where your provider terms allow reuse, set it to 1–3600. [Brave offers storage rights separately](https://brave.com/search/api/). Leave caching off unless all selected plans permit it.

Each gateway repository has its own in-memory cache of up to 128 successful provider results. The cache matches owner, repository, visibility, provider, query, lifetime and credential fingerprint. Expired entries are ignored and pruned on access. No URLs, API keys, raw pages, MCP replies or failed searches are persisted in this cache. Restarting empties it. CLI and Action caches last only for the current invocation. A council shares one lookup pass. Draft proposals and approvals both read fresh evidence. Only questions reuse gateway search results across tasks.

The built-in web search adapters cover Brave, Tavily, Exa, [Firecrawl](https://docs.firecrawl.dev/api-reference/endpoint/search), Serper, [Jina Search](https://docs.jina.ai/), [Parallel](https://docs.parallel.ai/search/search-quickstart), [SearXNG](https://docs.searxng.org/dev/search_api.html) and a custom HTTPS adapter. Use `firecrawl`, `serper`, `jina`, `parallel`, `searxng` or `custom` in the provider order. The first four use `FIRECRAWL_API_KEY`, `SERPER_API_KEY`, `JINA_API_KEY` and `PARALLEL_API_KEY`. Search never opens the returned URLs.

Set `SEARXNG_URL` to the approved instance's HTTPS search endpoint with JSON enabled. Set `HEXYBOT_CUSTOM_SEARCH_URL` to an operator-owned HTTPS adapter. HexyBot preserves operator-configured endpoint parameters and sets `q`, `format=json` and `limit=3`. Avoid putting credentials in URL parameters. The adapter returns `{"results":[{"url":"https://example.org/docs","content":"excerpt"}]}`. The host must restrict egress to approved endpoints and prevent redirects. For Crawl4AI or another self-hosted extractor, offer a fixed read-only MCP tool with approved resources. For combined search with extraction, run the approved crawler behind the custom adapter and enforce URL policy, quotas and response limits there.

## Connect an MCP tool

Use `linear`, `notion`, `sentry`, `cloudflare`, `figma`, `confluence`, `datadog` or `mcp` for a custom server. These are source labels for a fixed HTTPS MCP call. The operator supplies the compatible endpoint and exact tool. Use a read-only, resource-scoped credential and a server that enforces the grant. A `readOnly` flag cannot make a write-capable tool safe.

Keep the whole connection in a secret. For the example's repository-specific spec, set `HEXYBOT_REPOSITORY_MCP_CONNECTIONS` to a JSON object like this, replacing the placeholder in private storage.

```json
{
  "project-spec": {
    "ownerId": 12,
    "repoIds": [34],
    "kind": "linear",
    "endpoint": "https://gateway.example.test/mcp",
    "tool": "get_issue",
    "arguments": { "id": "QA-1" },
    "readOnly": true,
    "token": "<scoped bearer credential>"
  }
}
```

`HEXYBOT_MCP_CONNECTIONS` has the same format for shared connections and allows multiple repository IDs per grant. A repository grant must name exactly one ID. Choose different source IDs across the two stores. Duplicate IDs, mismatched tenants, kinds or malformed credentials make the lookup unavailable. Changing a slot cannot redirect another connection's token. The client requires MCP 2025-11-25, a bearer credential and a fixed tool with fixed arguments. It never starts a command, lists tools or accepts arguments from a model. Restrict network egress to approved services.

For OAuth servers, replace the grant's `token` with an `oauth` object containing `tokenUrl`, `clientId`, `clientSecret` and `refreshToken`. HexyBot uses the [refresh grant](https://www.rfc-editor.org/rfc/rfc6749#section-6) with HTTP Basic client authentication before each read. Configure an HTTPS token endpoint and a reusable refresh token. Enrollment and credential rotation stay with the operator. Servers requiring refresh token replacement after every use need an external broker.

## Delegate reads to agents

Add `"delegate": true` to an individual private MCP connection to offer its
approved result to Pi and [ACP sessions](acp.md#delegated-reads). To limit
the tool to named gateway profiles use `"delegate": ["default", "lead"]`.
Standalone review uses `default`. Select the source for the relevant tasks
and paths as usual. On Cloud, use the installation-scoped gateway grant
and the existing knowledge source and repository controls. Never put
credentials or endpoint details in the dashboard catalog.

The host still performs each fixed upstream read during research so approval
and retry compare the same evidence. An eligible agent can use `search_tools`,
`describe_tool` and `call_tool` to retrieve those excerpts on demand. A call
takes the source ID as `name`. It cannot supply upstream arguments, refresh
the snapshot, publish changes or access another installation. Source IDs
must be safe to disclose to the model. Profile filters apply to the tools
and corresponding review, question and draft knowledge entries. They cannot isolate other
task inputs or information repeated in agent replies.

The host shares 12 tool attempts across a research result, including denied
calls. Pi allows four tool rounds with up to four calls each and one final
answer. Managed jobs reserve each additional inference against the same job.
Activity records operation names and outcomes without queries or excerpts.
Fixed-call review routers and Action teams keep inline evidence. Unset
`delegate` to return to inline evidence on the next research pass.

## Import a review skill

Inspect a trusted [Agent Skills](https://agentskills.io/specification) file and run `node "$HEXYBOT" skill /trusted/lifecycle/SKILL.md`. Review the resulting JSON, add it to `sources` and select it in a slot. The importer prints the content to your terminal. Keep it out of CI logs.

```markdown
---

name: lifecycle
description: Check resource ownership in components
---

Check that each subscription has a matching cleanup when a component unmounts.
```

This subset accepts a regular file up to 16 KiB with YAML name and description and up to 2,000 characters of body text. Optional license, metadata and compatibility fields are discarded. Skills suggest checks. They cannot authorize tools, run scripts or load adjacent files. HexyBot skips proposed SKILL.md and .mcp.json files during review and never discovers skills in a PR checkout.

## Deploy the settings

**GitHub Actions** — Use the pinned [review workflow](../examples/review.yml). Put the non-sensitive catalog in an organization or repository Actions variable and the optional second setting in a repository variable. Keep lookup credentials in the protected `hexybot-reason` environment. Preparation selects credential names for sources matching the patch. The workflow makes those secrets available only to the selected review reasoning step. Any matching private MCP source selects both connection stores, so scope both stores to the current runner. Existing workflows require an explicit upgrade. The separate issue triage Action does not use this catalog.

Treat anyone able to override the catalog, edit the trusted workflow or access its secrets as an operator. GitHub variable precedence alone cannot enforce an organization policy against a repository administrator. Never distribute a JSON secret containing another project's credentials to its runner. Use a separate, filtered grant per repository or a trusted gateway when teams have different access.

**App gateway** — Use the unprefixed names for a single repository. For [multiple repositories](gateway.md#host-multiple-repositories-in-one-container) use `HEXYBOT_INSTALLATION_123__HEXYBOT_KNOWLEDGE` and the same installation prefix on shared lookup keys and grants. For alpha.json use `HEXYBOT_REPO_ALPHA__HEXYBOT_REPOSITORY_KNOWLEDGE` and `HEXYBOT_REPO_ALPHA__HEXYBOT_REPOSITORY_MCP_CONNECTIONS`. A repository-specific search key takes precedence. An installation catalog cannot be replaced by the repository's own catalog. Keep the existing gateway policy and authorization checks in place. Restart after edits. An invalid repository selection disables knowledge for that repository and logs its numeric ID. Other repositories can still start.

Only private gateway tasks with an authorized actor can use these sources. A change to the supplied evidence invalidates a pending draft approval. Request a fresh proposal. If a worker lost the acknowledgement after publishing a branch, retry the original job. A publication checkpoint and an existing task branch allow recovery without retrieving the original provider results. The publisher pins the observed commit and rechecks authorization, base, marker, paths and both trees. A missing branch still requires fresh evidence. Existing [gateway diagnostics](gateway.md#select-private-mcp-context) remain separate.

## Understand a review and roll back

`Additional context` lists source categories or successful search engines and a status. `used` means supplied to the reviewer. `unavailable` covers missing credentials, invalid grants and rejected or failed responses. `limit` means a budget was reached. Reviews continue with remaining sources. Three logical reads are allowed by default. Set `maxLookups` from 0 to 6. An MCP handshake and call count as one read. Each search provider attempt counts separately. Network work has a ten-second deadline and excerpts share an 8 KiB JSON budget. Retrieval adds provider charges and input tokens, with no extra model pass.

Reviewers are asked to cross-check claims against the diff. If a reviewer supplies a supporting quote, HexyBot verifies its exact presence in the cited external excerpt and strips it before publication. A skill cannot be a citation. This checks provenance only. It cannot establish truth, detect every omitted citation or guarantee a model never repeats sensitive text. Keep sources safe for the output audience. The publisher still checks the current patch, configuration and finding locations.

To stop all reads and skills, remove the catalog or disable the repository, remove its credentials and restart any gateway. To turn off only remote calls, set `maxLookups` to zero and restart to clear caches.

## Design references

[CodeRabbit scopes](https://docs.coderabbit.ai/connections/scopes-review) informed inheritance and repository overrides. [CodeRabbit's review context](https://docs.coderabbit.ai/knowledge-base/mcp-context) informed retrieval before review and source disclosure. [GitHub Copilot](https://docs.github.com/en/copilot/how-tos/copilot-on-github/customize-copilot/configure-mcp-servers) separates MCP credentials and selects tools. [Claude Code](https://code.claude.com/docs/en/mcp) documents centrally managed restrictions. HexyBot requires explicit enrollment and keeps every call on the host.

Among [Pi packages](https://pi.dev/packages), [pi-web-access](https://pi.dev/packages/pi-web-access) informed ordered fallback and bounded reuse. [pi-search-multi](https://pi.dev/packages/pi-search-multi) informed rank fusion. [pi-mcp-adapter](https://pi.dev/packages/pi-mcp-adapter) and [context-mode](https://pi.dev/packages/context-mode) favor loading only relevant context. HexyBot implements these ideas directly so reviews can run with fixed tools, no extension loader and no shared filesystem cache. Existing [teams](orchestration.md) cover specialist reviews without giving agents delegation rights.

## Operate the gateway

Enable the authenticated admin dashboard and select a source for `work` or `question`. Knowledge & Extensions shows the effective gateway sources, where each was selected, the fixed tool or key status and approved tasks and paths. Disable a source to stop future reads. Enable restores the configured selection only. Test read checks the live private repository and makes a fresh request against the approved resource. It consumes budget and reports status without displaying the response. These switches have no effect on separate Actions runners.

For a shared daily search ceiling set `HEXYBOT_INSTALLATION_123__HEXYBOT_SEARCH_BUDGET` to a JSON value such as `{"dailyMicros":50000,"prices":{"brave":5000,"tavily":8000,"exa":7000}}`. Replace the example prices with your contract rates in millionths of a US dollar per attempt. Use `HEXYBOT_SEARCH_BUDGET` on a single gateway. The SQLite ledger reserves the price before dispatch across repositories of that installation sharing the data directory, resets at UTC midnight and counts failed attempts. Missing prices block that provider when a budget is configured. Cache hits are free. This limit excludes other deployments, model calls and MCP fees.

The administrator can download the last 500 events as [OTLP JSON](https://opentelemetry.io/docs/specs/otlp/). Each export generates new span identifiers. Events contain source or provider identifiers, result, timing and available cost estimates. Keep identifiers non-sensitive. Export is manual and repeated downloads overlap.

Repository intelligence summarizes the latest recorded outcomes for up to
100 draft jobs created in the last 90 days under the current policy. A count
of checked candidates excludes proposals rejected before verification.
Repeated failures suggest diagnostic steps. Redaction can remove outcomes.

Record confirmed, missed or dismissed outcomes by PR and topic. A missed
defect counts toward the same check as a confirmed finding and suggests a
regression fixture with a passing control. Inspect recent observations,
record a correction or forget one PR and topic. Each edit clears approval. Approvals bind the evidence and current policy.
Approve existing reminders again after upgrading from rules-only approval.
Use the [local replay and strategy comparisons](quality.md#repository-intelligence)
to evaluate changes before approval.

Each PR has one vote per topic. A majority of at least three proposes a fixed reminder. Approve the displayed revision to apply it to private gateway tasks using context. A changed rule set requires fresh approval. Votes expire after 90 days. Revoke stops using the reminders. Bot comments, merges and silence never count as feedback.

With gateway conversations and knowledge configured, set
`HEXYBOT_LEARNING_COMMANDS=true` for a private repository to let a configured
owner with current GitHub admin permission record feedback. Use a new top-level
comment on an open same-repository PR. The comment must be the latest one,
unedited and match exactly. Use one [learning topic](quality.md#repository-learning).

- `@hexybot remember retries` records a confirmed concern.
- `@hexybot incorrect retries` records a dismissal.
- `@hexybot missed retries` records a missed defect.
- `@hexybot forget retries` removes this PR's vote for the topic.

These commands do not invoke a model or post a response. Inspect the admin
console to verify the result and approve any changes. Remove the setting to
disable intake. Revoke reminders separately. Use the console for older PRs.

For opt-in reuse, run `node dist/cli.js propose-skills OWNER_ID REPO_ID FEEDBACK.json`
with the same private input as `learn`. The output contains only fixed skill
templates for qualifying topics. A topic can itself disclose sensitive context.
Review before sharing. Enroll the chosen skill in the trusted catalog and
select its allowed tasks, repositories and paths. Catalog entries persist
until removed, independently of the source votes. No sharing happens automatically.

When a clarification offers numbered options, reply with `@hexybot answer TOKEN 2`. To annotate a plan use `@hexybot implement-plan TOKEN step 2 Preserve whitespace`. The note goes into a new proposal and grants no publishing rights. With gateway knowledge indexing enabled, directory matches can use deduplicated line ranges from large files. Explicitly selected files stay complete. Questions include a fresh outline of selected symbols, paths and commit so the model can distinguish revisions.

## Additional review options

- Select a built-in skill with `{"kind":"skill","builtin":"accessibility"}`. The other names are `performance`, `minimal-change`, `react` and `web-compatibility`.
- Select `{"kind":"diagnostics"}` for local changed-line checks. Optionally supply `HEXYBOT_DIAGNOSTICS` as `{"digest":"<snapshot digest>","report":...}` using the [analyzer](quality.md) format or SARIF from a trusted compiler, language server or linter. A mismatched snapshot makes that source unavailable. The reviewer never starts project tooling.
- With a catalog, the Action uses GitHub metadata access to recheck repository ID, owner and visibility before retrieval. An unavailable or changed scope stops reasoning. Upgrade all phases together.
- Set the Actions variable `HEXYBOT_COUNCIL_ADVISOR=true` for three-member councils. The third member independently checks locations reported by just one of the first two. It receives no earlier opinions. The advisor runs a general review if both reviewers agree and either reports a context gap. Otherwise HexyBot skips the third call. The extra sequencing may increase latency.
- For an explicit visual comparison set `HEXYBOT_VISION_KEY` and `HEXYBOT_VISION_MODELS` to a dedicated API key and a list such as `[{"model":"gpt-4.1-mini","vision":true}]`. Run `node "$HEXYBOT" visual before.png after.png`. This sends both files in full to the first configured [OpenAI vision model](https://developers.openai.com/api/docs/guides/images-vision). Use sanitized PNG screenshots up to 2 MiB each. Inspect the one-line observation locally. It cannot post or approve a change.
