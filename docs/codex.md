# Connect Codex to HexyBot

Run the [built CLI](review.md#build-once) on the machine that will use the account. The operator signs in once from the private panel or a terminal. A browser on another device can complete the approval. Routine jobs run without an interactive session. HexyBot uses Pi and its own login store. Signing into another Codex client does not enroll HexyBot.

## Set reasoning effort

Set `HEXYBOT_CODEX_REASONING_EFFORT=medium` in the CLI or gateway process to request medium reasoning on every Codex subscription call, including panel tests. Restart the gateway after a change. Leave it unset to keep the existing SDK default. This setting does not change model selection or other providers.

The installed model catalog determines which of `off`, `minimal`, `low`, `medium`, `high`, `xhigh` and `max` are available. For example, `gpt-6.3-astra` accepts `medium` and rejects `off`. An empty, unknown or unsupported value stops engine creation before a model request. Choose a level supported by every configured Codex model in the process. Higher effort may increase latency and subscription usage.

## Interpret response diagnostics

The gateway provider table and Action request logs distinguish explicit refusals, content filtering, output limits, access denial, invalid JSON, recognized connection failures and timeouts when the provider exposes those signals. Filtering still blocks review recovery. Invalid JSON means the reply could not be parsed when JSON was expected. A parseable reply must still pass task validation. Some providers flatten refusal text into a normal message, so a missing refusal signal does not prove the model completed a review.

## Sign in from the private panel

For a local trial on a Mac or Linux host with Node 24 and [frozen dependencies](review.md#build-once), run `node scripts/codex-panel.ts` from the trusted checkout. Open the printed loopback URL in a browser on that machine. Use username `operator` and copy the password from the printed private file. Choose **Models** in the setup navigation. The standalone panel closes after 30 minutes or Ctrl+C and removes the password file on normal exit. It allows up to three live tests per launch. It works without a GitHub App and uses the same unnamed local login as the CLI. The login persists after the panel closes.

For a private gateway, first configure the [named accounts](providers.md#enroll-codex-on-a-private-gateway) and their encryption secret. Enable [GitHub sign-in](gateway.md#github-sign-in-for-repository-administrators) and `HEXYBOT_DASHBOARD_ADMIN=true`. Open **Manage model connections** at `/operator`. For a loopback-only process you can also use a [local password](gateway.md#monitor-the-queue) over an SSH tunnel with the same port on both ends. The gateway offers only names from configured routes and team profiles. If several profiles use a name, check the displayed test model before testing.

1. Choose **Connect Codex** or **Reconnect Codex**. Choose **Copy code and open Codex sign-in** and paste the code into OpenAI’s page. If clipboard access is unavailable, select the displayed code and copy it manually. The [Codex device flow](https://developers.openai.com/codex/auth/) supplies a separate code and URL. HexyBot keeps the code out of that URL. Complete approval within ten minutes. Keep the original page open. Only the requesting browser session sees the code. **Cancel** stops waiting and preserves the previous login.
2. Wait for **Sign-in complete**. The page refreshes while a request is pending. If the code expires, start a new request. Refresh the page before submitting a stale form.
3. Select **Test connection · 1 call** to send a fixed synthetic prompt using only that account. A pass confirms the selected model returned the expected text. This consumes quota. The gateway requires an enabled, unpaused queue and charges a daily call reservation even if the test fails. No repository files or GitHub writes are involved.
4. To remove a login, expand **Disconnect** and select **Remove saved login**. This affects every listed profile using that account. Revoke access separately at the provider. Keep password-based operator routes on loopback.

## Connect other subscriptions

The local panel offers six sign-in options. Its non-Codex logins are for local connection tests only and live in private plaintext files named `~/.hexybot/oauth-<provider>.json`. The gateway uses separate encrypted credentials for each provider, installation and name. Configure the same dedicated `HEXYBOT_CODEX_SECRET` for all subscription profiles in one installation. The Codex terminal commands apply only to Codex.

| Gateway provider       | Approval                                                                                                                                                                                                    |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `codex`                | Use the OpenAI device page as described above.                                                                                                                                                              |
| `oauth/github-copilot` | Sign in to GitHub.com. Pi may enable additional Copilot models during enrollment.                                                                                                                           |
| `oauth/kimi-coding`    | Approve the device with your Kimi Coding account.                                                                                                                                                           |
| `oauth/meta`           | Approve Meta access for Pi to obtain a Muse API key. Muse ACP has separate authentication.                                                                                                                  |
| `oauth/xai`            | Approve the device with your xAI account for Grok.                                                                                                                                                          |
| `oauth/openai`         | Open ChatGPT sign-in and refresh the panel after approval. If the loopback redirect fails, paste the complete redirect URL into the private panel and choose **Finish sign-in**. Treat the URL as a secret. |

For example, merge these fields into a gateway policy to use Codex by default and Kimi for dependency tasks. Each profile shows its credential order. An exhausted account can advance to the next one. Authentication failures require operator attention. Select a test model after signing in. Local options come from the installed catalog and gateway options come from your routes. A successful test leaves routing unchanged.

```json
{
  "provider": "codex",
  "credentials": ["work"],
  "profiles": {
    "maintenance": {
      "provider": "oauth/kimi-coding",
      "model": "kimi-for-coding",
      "credentials": ["work", "reserve"]
    }
  },
  "routes": { "dependencies": "maintenance" }
}
```

Use accounts authorized for the data and workload. The **API keys and coding plans** section links to setup for Command Code, GLM, OpenCode Go, DeepSeek, MiniMax, OpenAI and Claude. Keep keys in the secret manager. [Anthropic restricts third-party subscription login](https://code.claude.com/docs/en/legal-and-compliance). Under **Agent sign-in**, follow the links for Gemini via Antigravity and Muse ACP and authenticate the agent on the gateway host. See [provider configuration](providers.md) for routing.

## Choose the login scope

| Use                        | Sign in                                                                  | Check state offline                                       |
| -------------------------- | ------------------------------------------------------------------------ | --------------------------------------------------------- |
| Local staged review        | `node "$HEXYBOT" login codex`                                            | `node "$HEXYBOT" status codex`                            |
| Named local review account | `node "$HEXYBOT" login codex work`                                       | `node "$HEXYBOT" status codex work`                       |
| Private gateway            | `node "$HEXYBOT" login codex work /srv/hexy/policy.json`                 | `node "$HEXYBOT" status codex work /srv/hexy/policy.json` |
| GitHub Actions             | Configure a [provider API key](review.md#install-in-a-github-repository) | Check the protected environment configuration             |

Set `HEXYBOT` to the absolute path of the trusted build's `dist/cli.js`. Use the same POSIX user and persistent home directory for enrollment and execution. For SSH allocate a terminal. HexyBot rejects Codex logins in CI and GitHub Actions, including self-hosted runners.

The unnamed local file is plaintext at `~/.hexybot/codex.json` with mode `0600`. Named logins require a stable random `HEXYBOT_CODEX_SECRET` of at least 32 characters injected by a secret manager. Use a separate secret for each installation. The encrypted files are bound to their name and scope. Local and gateway accounts named `work` are independent. Keep the private directory outside repositories, caches, artifacts and untrusted jobs.

## Sign in and run unattended

1. Run the sign-in command for the desired scope. Keep the terminal open. Open the OpenAI device URL printed by HexyBot, verify the account and enter the one-time code there. Only approve a request you initiated. Never paste the code or tokens into an issue, chat, ticket or log. See [OpenAI authentication](https://developers.openai.com/codex/auth/) for account settings.
2. Wait for `Codex account connected.` and run the matching status command. A `connected` result checks the saved state locally. It cannot establish model access, credit or successful refresh. `doctor` checks only the presence of the unnamed file.
3. For the gateway, merge the following fields into a [complete policy](gateway.md#connect-a-repository). Enroll each listed name using that same policy file. A single name works. Add more in priority order when each account is authorized for the same data.

   ```json
   {
     "provider": "codex",
     "credentials": ["work", "reserve"]
   }
   ```

4. From the trusted build, run `node "$HEXYBOT" admin config /srv/hexy/policy.json /srv/hexy/tasks.sqlite` and verify the effective routes. Start the configured service with `node "$HEXYBOT" gateway /srv/hexy/policy.json /srv/hexy/tasks.sqlite` or restart it after changing policy. Verify a single authorized triage request on a disposable installation. This can post a GitHub comment. Check `admin status` and `admin cost` with the same policy and database paths. The local review test below cannot verify a gateway login.

If the panel denies a form submission, reopen the original panel URL in the same browser to load a fresh token. Keep cookies enabled for the loopback address. The panel requires the exact origin and rejects submissions from other sites or opaque origins.

## Test a local login with a synthetic patch

The final command sends one small diff to Codex and can consume plan quota. The subshell leaves the caller's checkout untouched. Run the following in a POSIX shell with Node 24, Git and `HEXYBOT` set. For named local credentials append `--credentials work,reserve` to the live review command.

```sh
(
  set -eu
  scratch=$(mktemp -d)
  trap 'rm -rf -- "$scratch"' EXIT
  cd "$scratch"
  git init -q
  printf '%s\n' 'export function minimum(a, b) {' '  return Math.min(a, b);' '}' > minimum.js
  git add minimum.js
  git -c user.name=Fixture -c user.email=fixture@example.invalid -c commit.gpgsign=false -c core.hooksPath=/dev/null commit -qm baseline
  printf '%s\n' 'export function minimum(a, b) {' '  return Math.max(a, b);' '}' > minimum.js
  git add minimum.js
  node "$HEXYBOT" review --staged --provider codex --dry-run
  node "$HEXYBOT" review --staged --provider codex --json </dev/null
)
```

Expect a successful JSON response with provider `codex`. A useful finding identifies the min/max inversion at line 2. An empty findings list means inference completed but missed the defect. A successful first call does not verify refresh or failover.

## Recover or disconnect

- **No prompt or expired code.** Use an interactive terminal and check whether device login is enabled for your account or workspace. Let the previous attempt finish before starting another. An abandoned lock directory under `~/.hexybot` may be removed only after confirming that no process is using that credential.
- **Missing or unreadable login.** Check the user, home, file permissions, credential name, policy installation and repository IDs, and secret manager injection. Keep the directory private with mode `0700`. If the encryption key is lost, enroll again.
- **Reauthentication required.** Repeat the original login command for that exact scope and check status before retrying. For temporary outages, throttling and quota exhaustion see [error recovery](providers.md#recover-from-errors). A rejected login does not advance to another account.
- **Disconnect.** Remove the account from active routes, restart the affected gateway and let active calls finish. Replace `login` with `logout` in the original command, preserving the name and policy path. This deletes HexyBot's local record. Revoke access with the provider separately if the account or credentials were compromised.

## Other dashboard integrations

GitHub App installation management, tracker authorization and notification delivery tests remain separate from model sign-in. See [gateway operations](gateway.md#operate-and-recover) and [connectors](connectors.md).
