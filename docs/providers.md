# Gateway providers and credential order

Use one provider for every job by setting only the top-level provider and model in the [installation policy](gateway.md#connect-a-repository). Add profiles and routes for exceptions. The gateway reads this policy from the operator's host. Issue text cannot supply a model name, credential or executable.

## Choose a model by task

Merge the following fields into the [disabled installation example](../examples/installation.json). The example uses Command Code by default, DeepSeek for CI investigations and a pair of Codex logins for approved drafts. Drafting also requires [draft permissions and verification settings](gateway.md#enable-verified-drafts).

```json
{
  "provider": "command-code",
  "profiles": {
    "investigate": {
      "provider": "pi/deepseek",
      "model": "deepseek-v4-pro",
      "secrets": ["HEXYBOT_MODEL_KEY_FIRST", "HEXYBOT_MODEL_KEY_SECOND"]
    },
    "build": {
      "provider": "codex",
      "model": "gpt-6.1-terra",
      "credentials": ["work", "reserve"]
    }
  },
  "routes": { "ci": "investigate", "draft": "build" }
}
```

The gateway uses `triage` for recommendations and `draft` for the implementation lead. Both inherit the top-level profile independently. Override a recommendation with `fix`, `implement`, `ci`, `dependencies` or `upstream-port`. Clarification keeps that choice. Approval moves to the draft route. [Draft specialists](orchestration.md#gateway-team-recovery) can each use a different profile. Check the effective routes with `admin config` and restart the gateway after edits. Changing an active route or credential order changes the policy revision.

| Account                         | Provider                        | Default key or setup        |
| ------------------------------- | ------------------------------- | --------------------------- |
| Command Code                    | `command-code`                  | `CMD_API_KEY`               |
| OpenAI API                      | `openai`                        | `OPENAI_API_KEY`            |
| GLM Coding Plan                 | `pi/zai` or `pi/zai-coding-cn`  | `HEXYBOT_PI_API_KEY`        |
| OpenCode Go                     | `pi/opencode-go`                | `HEXYBOT_PI_API_KEY`        |
| DeepSeek                        | `pi/deepseek`                   | `HEXYBOT_PI_API_KEY`        |
| MiniMax Coding Plan             | `pi/minimax` or `pi/minimax-cn` | `HEXYBOT_PI_API_KEY`        |
| Codex OAuth                     | `codex`                         | Enroll named accounts below |
| Claude Code subscription        | `claude-code`                   | Pin the native client       |
| Antigravity Gemini or Muse Code | `acp`                           | Pin an isolated agent below |

For GitHub Copilot, Kimi Coding, Meta Muse, ChatGPT and Grok, use the [subscription provider IDs and sign-in steps](codex.md#connect-other-subscriptions). The private operator panel supports connection tests and disconnect for each subscription account.

Use the endpoint region and key issued for your plan. Check that your account permits the intended client and automation. For Pi routes supply an exact model ID from `node dist/cli.js models pi/opencode-go`, substituting the provider you want. The installed catalog and synthetic HTTP tests establish routing. Live plan access, quota formats and model availability still need verification.

## Per-provider proxies

### Choose where the job runs

- **Gateway** · Open **Manage model connections → Provider proxies**. Each provider or agent profile shows its source and configured field names. Host settings lock the whole provider. To let trusted administrators redirect model traffic, set `HEXYBOT_DASHBOARD_PROXIES=true` alongside `HEXYBOT_DASHBOARD_ADMIN=true` and restart. Grant this only to admins you trust with network access. Save replaces all four fields for future requests and agent launches. Clear removes the override. Values are never shown again. The gateway encrypts overrides in its queue database using a key derived from `HEXYBOT_STATE_SECRET` and the installation, repository and provider. Disabling the proxy flag ignores stored settings until re-enabled. Removing host settings can reactivate a saved override.
- **GitHub Actions** · The panel links to the repository’s Actions secrets and shows the workflow environment mapping. Store the values on GitHub at repository scope, or grant selected repositories access to an organization secret. Map only the fields you use on the trusted model step. With [optional GitHub publishing](gateway.md#save-to-github-actions), admins can set a new value. GitHub never returns the stored value. Gateway settings do not propagate to Actions.
- **Local sign-in panel** · Overrides last until the panel closes and apply to its own sign-in and test requests. Use environment variables for CLI runs.

### Host environment

Set proxy variables in the environment that runs HexyBot. Leave them unset to keep existing network behavior. Each provider uses its own settings, including when a job switches providers. Keep proxy credentials in a secret manager and restart the gateway after changes.

```sh
export HEXYBOT_PI_DEEPSEEK_HTTPS_PROXY=http://proxy.example:8080
export HEXYBOT_OPENAI_HTTPS_PROXY=https://other.example:8443
export HEXYBOT_CODEX_ALL_PROXY=http://proxy.example:8080
export HEXYBOT_ACP_FAST_HTTP_PROXY=http://agent.example:8080
export HEXYBOT_ACP_FAST_HTTPS_PROXY=http://agent.example:8080
export HEXYBOT_ACP_FAST_ALL_PROXY=http://agent.example:8080
export HEXYBOT_ACP_FAST_NO_PROXY=localhost,127.0.0.1,.internal.example
```

For HTTP clients use `HEXYBOT_<PROVIDER>_<VARIABLE>`. Uppercase the provider ID and replace slashes and hyphens with underscores. For example, `pi/deepseek` becomes `PI_DEEPSEEK`, `command-code` becomes `COMMAND_CODE` and `oauth/github-copilot` becomes `OAUTH_GITHUB_COPILOT`. The OpenAI API, Codex and `oauth/openai` have separate settings. Shadow evaluations use `JEV`, `PI_DEEPSEEK` and `OPENAI` for Jev, Flash and Luna respectively.

- HexyBot uses HTTP or HTTPS proxy URLs for provider requests, Pi login and refresh traffic, and optional DeepSeek balance checks. Browser sign-in uses the browser's own network settings. For HTTPS requests the order is `HTTPS_PROXY`, `ALL_PROXY`, then `HTTP_PROXY`. For HTTP requests it is `HTTP_PROXY`, then `ALL_PROXY`. Use `NO_PROXY` for comma-separated hosts to bypass. A failed proxy connection does not cause a direct retry. GitHub and webhook traffic keep their existing settings.
- For gateway agents use `HEXYBOT_ACP_<PROFILE>_<VARIABLE>` or `HEXYBOT_CLAUDE_CODE_<PROFILE>_<VARIABLE>`. Use `DEFAULT` for the top-level agent. A profile named `fast` receives the four example settings as `HTTP_PROXY`, `HTTPS_PROXY`, `ALL_PROXY` and `NO_PROXY` at launch. Only configured values are passed. The launcher must preserve them and the agent decides which proxy schemes and bypass rules it supports. Use network controls if direct access must be prohibited.

## Ordered credentials

For API profiles use `"secret": "HEXYBOT_MODEL_KEY_FAST"` or an ordered `secrets` array of environment variable names. The top-level provider also accepts `secrets`. Inject the values through a secret manager. The unsuffixed `HEXYBOT_MODEL_KEY` selects the default key in the table. Never reuse a key across providers.

For Codex and other OAuth subscriptions use an ordered `credentials` array at the top level or inside a profile. Both arrays accept one or more unique entries. Each request starts at the first entry without a recent exhaustion signal. HexyBot sends the same input to the next authorized account only after HTTP 402 or a recognized quota error in a 400, 403 or 429 response. This includes structured Codex usage limits and selected [GLM](https://docs.z.ai/api-reference/api-code) and [MiniMax](https://platform.minimax.io/docs/api-reference/errorcode) balance and plan codes. Unknown errors, ordinary throttling, authentication failures, timeouts and invalid model output never advance the list. Each extra gateway attempt rechecks authorization and consumes another call from `maxCalls`. The original deadline still applies. Exhaustion stops the request after one pass.

## Recover from errors

The gateway can retry a job after HTTP 408, ordinary 429 throttling, 500, 502, 503 or 504, including those statuses during Codex refresh. It also retries model connections refused before sending data, temporary DNS failures and connection timeouts. The queue waits 15 seconds before the first retry and doubles the delay up to the configured attempt limit. Each new provider call still consumes budget. A connection reset after sending data has an uncertain outcome and stops the job.

### Rate limits and backup models

Set `"backupModel": "your-approved-model-id"` beside `model` at the top level or in a named gateway API profile. Choose a different model that accepts the same input and output format on the same provider and key. Check its price and access first. Subscription and native agent profiles do not accept this option.

On successful API calls the gateway reads paired `x-ratelimit-remaining-requests` and `x-ratelimit-reset-requests` headers, and their `tokens` equivalents. With one request or at most 1,024 tokens left it prefers a healthier model for the next call. If both are low it prefers the primary. Zero blocks that model until reset. If both are blocked, or the only model is blocked, the queue waits for the earliest reset. Reset durations such as `1m30s` must be positive and at most 24 hours. Missing or invalid pairs give no guidance.

HTTP 429 throttling with `Retry-After` (seconds or GMT date) delays a queued retry by up to 24 hours, subject to the usual backoff and attempt limit. Confirmed credit exhaustion still follows the credential order above. Retry times and capacity hints persist in SQLite across workers and restarts. Confirmed exhaustion is remembered for five minutes. Providers may share limits across models.

The gateway inspects at most 16 KiB of an error response for quota codes and discards the body before the model SDK processes it. A malformed or oversized quota response cannot authorize another account. For a failed job, inspect the gateway status and budget, check the provider account, and use the [gateway administration commands](gateway.md) after correcting the problem. Cancellation discards late replies and cancels queued waits for a Codex login. If an ACP agent offers a model configuration option, it must confirm the requested selection before receiving task input.

### Schedules and spending

Profiles are available all day by default. Add only the settings you need under `routing` in the installation policy. This example permits the default model overnight in Hong Kong. At other times the gateway can use the existing named profile `daytime`. With no fallback it waits for the next opening.

```json
{
  "routing": {
    "windows": {
      "default": { "zone": "Asia/Hong_Kong", "start": "22:00", "end": "06:00" }
    },
    "fallbacks": { "default": ["daytime"] },
    "allowPaidFallback": true,
    "reserveRequests": 2,
    "dailyUsd": 5,
    "monthlyUsd": 60,
    "taskUsd": 1
  }
}
```

Each profile can have one daily window in a named time zone. Start is inclusive and end is exclusive. The window covers its keys and `backupModel`. Use separate profiles for different windows. Set hours from your contract. HexyBot does not fetch price schedules or stop a call already in progress.

- `fallbacks` lists up to three additional approved destinations per starting profile. Each can receive the full task. There is no chaining. ACP agents stay on their original route. Existing ordered credentials remain separate. Each dispatched request rechecks authorization and consumes budget.
- `included` lists profiles covered by a subscription, for example `["work"]`. These count as zero incremental USD and take precedence among similarly healthy models. Only mark a profile included when every key and model is covered without overage. Other profile fallbacks require `allowPaidFallback`. An approved paid primary can still run.
- `reserveRequests` holds back reported requests for fixes and drafts. Otherwise the gateway prefers a model with enough remaining tokens for the prompt and 4,096 output tokens. Temporary outages cause a short cooldown. A failed call follows the existing retry rules. If the gateway can tell before dispatch that it needs to wait, it releases the job without charging a call or attempt.
- `checkBalance` enables a [DeepSeek balance check](https://api-docs.deepseek.com/api/get-user-balance/) for eligible `pi/deepseek` models, cached for five minutes. The fixed endpoint receives the key and no task data. An unavailable balance suspends that model and key. A failed probe leaves the balance unknown. Where supplied, [Codex response headers](https://github.com/openai/codex/blob/main/codex-rs/codex-api/src/rate_limits.rs) show credits and primary and secondary windows. At 95% used the gateway prefers a healthier option. At 100% it waits for reset or uses another eligible profile.
- `learn` enables a tie-breaker using the last 30 completed or failed jobs of the same kind per model. It starts at 80% until five outcomes are available and gives lower estimated cost a small preference. Returned refusals and invalid JSON still count toward the final job outcome. Drafts use only verification verdicts tied to a saved candidate. Completion includes downstream checks and infrastructure failures. It cannot establish answer quality. Without this setting, equal candidates keep configured order.

Set [token rates](gateway.md#reported-usage-and-cost) for paid models before enabling any USD limit. Missing rates exclude those models. Limits apply to gateway job estimates, with UTC day and month boundaries and a per-job total across retries. SQLite reserves prompt bytes plus 128 tokens and 4,096 output tokens at the configured rates before dispatch. Valid reported counts replace that estimate. Missing usage, crashes and failed calls retain the reservation. A daily or monthly shortage can defer work. A permanently unaffordable task fails. Use provider-side billing limits for a hard ceiling. Actual tokenization, fees and concurrent external usage can differ.

The authenticated dashboard shows recent dispatches, fallbacks, token counts, spending and reported capacity. Capacity is scoped by installation, repository, model and credential name. Concurrent requests can observe the same remaining balance. The gateway never stores prompts or keys in these accounting tables. The CLI and GitHub Action keep their existing routing.

## Enroll Codex on a private gateway

Follow the [Codex operator guide](codex.md) for the complete setup and verification procedure.

Use a dedicated POSIX service user and persistent private home for each installation. Inject a separate stable random `HEXYBOT_CODEX_SECRET` of at least 32 characters into enrollment and the gateway. Keep it separate from the webhook and state secrets. Sign in once per account in an SSH terminal as that user and complete each device prompt in your browser.

```sh
node dist/cli.js login codex work /srv/hexy/policy.json
node dist/cli.js login codex reserve /srv/hexy/policy.json
node dist/cli.js status codex work /srv/hexy/policy.json
```

Names start with a lowercase letter and contain up to 31 lowercase letters, digits or hyphens. Named credentials under `~/.hexybot` use AES-256-GCM with a key derived for the installation, repository and name. Refreshes are serialized and written atomically. Losing the secret requires enrollment again. Status reads local state offline. A rejected refresh or HTTP 401 can mark an account as requiring reauthentication. Repeat login for that name, then retry the stopped job. Use `logout codex work /srv/hexy/policy.json` to remove its local file. Revoke access at the provider separately.

For [local reviews](review.md#local-codex-login), omit the policy path during enrollment and run `node dist/cli.js review --staged --provider codex --credentials work,reserve`. Local names are separate from gateway names. The original unnamed login still uses its existing plaintext file. CI and GitHub Actions cannot use these logins.

## Use a Claude subscription

The `claude-code` gateway adapter calls the unmodified [Claude Code CLI](https://code.claude.com/docs/en/authentication) in print mode. The account owner signs in through the client on the agent host with `claude auth login --claudeai`. Check `claude auth status` in the same isolated environment. The gateway never imports the Claude token. See [Anthropic’s conditions for native client access](https://code.claude.com/docs/en/legal-and-compliance). For API billing use `pi/anthropic`.

Install the client separately and use a dedicated OS user or isolated container per trust boundary. Pin a read-only launcher that sets up the signed-in user’s home, forwards arguments and standard input unchanged and runs the trusted binary. The launcher receives only its configured [proxy variables](#per-provider-proxies). Keep gateway secrets, host keychains, repository files and the Docker socket inaccessible. Verify the client and launcher again after upgrades. A digest check is not a sandbox.

```json
{
  "provider": "claude-code",
  "model": "sonnet",
  "agent": {
    "executable": "/opt/hexy/isolated-claude",
    "sha256": "0000000000000000000000000000000000000000000000000000000000000000"
  }
}
```

Replace the example digest. In **Manage model connections**, find the configured agent profile and select **Test connection**. This uses plan quota. Use a current client supporting safe mode, disabled tools, strict MCP configuration and non-persistent sessions. Managed machine policies can still apply. The adapter limits responses to 48 KiB and waits at most 90 seconds. Authentication, revocation and usage limits stay with Claude Code. Sign out with `claude auth logout` inside that environment. Agent profiles do not automatically rotate accounts.

## Pin an isolated ACP agent

Use [Antigravity CLI](https://antigravity.google/docs/cli/acp/) for Gemini or [Muse Code](https://meta-models.github.io/muse-code-sdk/next/guides/editors-acp/) for Muse. Enroll the agent in its isolated environment. Set the executable to a trusted, read-only launcher that runs the signed-in agent there, with no access to gateway files, process secrets or Docker. Replace the placeholder digest with its verified SHA-256. The gateway passes the argument `acp` and only the configured [proxy variables](#per-provider-proxies). The launcher must provide its own restricted home and dependencies. A separate launcher can select each agent identity.

```json
{
  "provider": "acp",
  "model": "default",
  "agent": {
    "executable": "/opt/hexy/isolated-agy",
    "sha256": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
  }
}
```

Use `default` for the agent's configured model or an exact agent model ID. HexyBot requests an explicit selection through the ACP model configuration option or `session/set_model` before sending task data. A rejected selection stops the request. ACP authentication and billing stay with the agent. There is no automatic ACP account switching. The [ACP client](acp.md) denies permission prompts but cannot sandbox a process. Live Antigravity and Muse compatibility remains unverified.

These settings apply to the persistent gateway. [GitHub Actions](orchestration.md) uses its own API-key profiles.
