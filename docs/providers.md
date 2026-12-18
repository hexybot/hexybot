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
| Antigravity Gemini or Muse Code | `acp`                           | Pin an isolated agent below |

Use the endpoint region and key issued for your plan. Check that your account permits the intended client and automation. For Pi routes supply an exact model ID from `node dist/cli.js models pi/opencode-go`, substituting the provider you want. The installed catalog and synthetic HTTP tests establish routing. Live plan access, quota formats and model availability still need verification.

## Ordered credentials

For API profiles use `"secret": "HEXYBOT_MODEL_KEY_FAST"` or an ordered `secrets` array of environment variable names. The top-level provider also accepts `secrets`. Inject the values through a secret manager. The unsuffixed `HEXYBOT_MODEL_KEY` selects the default key in the table. Never reuse a key across providers.

For Codex use an ordered `credentials` array at the top level or inside a profile. Both arrays accept one or more unique entries. Each request starts at the first entry. HexyBot sends the same input to the next authorized account only after HTTP 402 or a recognized quota error in a 400, 403 or 429 response. This includes structured Codex usage limits and selected [GLM](https://docs.z.ai/api-reference/api-code) and [MiniMax](https://platform.minimax.io/docs/api-reference/errorcode) balance and plan codes. Unknown errors, ordinary throttling, authentication failures, timeouts and invalid model output never advance the list. Each extra gateway attempt rechecks authorization and consumes another call from `maxCalls`. The original deadline still applies. Exhaustion stops the request after one pass.

## Recover from errors

The gateway can retry a job after HTTP 408, ordinary 429 throttling, 500, 502, 503 or 504, including those statuses during Codex refresh. It also retries model connections refused before sending data, temporary DNS failures and connection timeouts. The queue waits 15 seconds before the first retry and doubles the delay up to the configured attempt limit. Each new attempt starts at the first credential and still consumes budget. A connection reset after sending data has an uncertain outcome and stops the job.

The gateway inspects at most 16 KiB of an error response for quota codes and discards the body before the model SDK processes it. A malformed or oversized quota response cannot authorize another account. For a failed job, inspect the gateway status and budget, check the provider account, and use the [gateway administration commands](gateway.md) after correcting the problem. Cancellation discards late replies and cancels queued waits for a Codex login. If an ACP agent offers a model configuration option, it must confirm the requested selection before receiving task input.

## Enroll Codex on a private gateway

Use a dedicated POSIX service user and persistent private home for each installation. Inject a separate stable random `HEXYBOT_CODEX_SECRET` of at least 32 characters into enrollment and the gateway. Keep it separate from the webhook and state secrets. Sign in once per account in an SSH terminal as that user and complete each device prompt in your browser.

```sh
node dist/cli.js login codex work /srv/hexy/policy.json
node dist/cli.js login codex reserve /srv/hexy/policy.json
node dist/cli.js status codex work /srv/hexy/policy.json
```

Names start with a lowercase letter and contain up to 31 lowercase letters, digits or hyphens. Named credentials under `~/.hexybot` use AES-256-GCM with a key derived for the installation, repository and name. Refreshes are serialized and written atomically. Losing the secret requires enrollment again. Status reads local state offline. A rejected refresh or HTTP 401 can mark an account as requiring reauthentication. Repeat login for that name, then retry the stopped job. Use `logout codex work /srv/hexy/policy.json` to remove its local file. Revoke access at the provider separately.

For [local reviews](review.md#local-codex-login), omit the policy path during enrollment and run `node dist/cli.js review --staged --provider codex --credentials work,reserve`. Local names are separate from gateway names. The original unnamed login still uses its existing plaintext file. CI and GitHub Actions cannot use these logins.

## Pin an isolated ACP agent

Use [Antigravity CLI](https://antigravity.google/docs/cli/acp/) for Gemini or [Muse Code](https://meta-models.github.io/muse-code-sdk/next/guides/editors-acp/) for Muse. Enroll the agent in its isolated environment. Set the executable to a trusted, read-only launcher that runs the signed-in agent there, with no access to gateway files, process secrets or Docker. Replace the placeholder digest with its verified SHA-256. The gateway passes the argument `acp` and an empty environment. The launcher must provide its own restricted home and dependencies. A separate launcher can select each agent identity.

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
