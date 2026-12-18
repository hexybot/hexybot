# Connect Codex to HexyBot

Run the [built CLI](review.md#build-once) on the machine that will use the account. The operator signs in once from a terminal. A browser on another device can complete the approval. Routine jobs run without an interactive session. HexyBot uses Pi and its own login store. Signing into another Codex client does not enroll HexyBot.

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

## Private dashboard recommendations

Today the [operator dashboard](gateway.md#monitor-the-queue) manages jobs. Enrollment uses the CLI. The following controls are proposed for the private dashboard.

| Integration    | Suggested controls and official destinations                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Codex          | Connect, reconnect, check status, test and disconnect for each scoped name. Start a fresh device request and show its expiring code only to the initiating operator.                                                                                                                                                                                                                                                                                                                                                             |
| API providers  | Open [Command Code Studio](https://commandcode.ai/docs/studio), [Z.AI keys](https://z.ai/manage-apikey/apikey-list), [OpenCode Console](https://opencode.ai/console), [DeepSeek setup](https://api-docs.deepseek.com/), [MiniMax keys](https://platform.minimax.io/user-center/basic-information/interface-key) or [OpenAI keys](https://platform.openai.com/api-keys) and [usage](https://platform.openai.com/usage). Match the account's region. Show key presence and test results. Keep secret values in the secret manager. |
| ACP agents     | Link to [Antigravity](https://antigravity.google/docs/cli/acp/) and [Muse](https://meta-models.github.io/muse-code-sdk/next/guides/editors-acp/) setup. Check launcher digest, protocol handshake and selected model separately from authenticated inference.                                                                                                                                                                                                                                                                    |
| GitHub App     | Link to [installation settings](https://docs.github.com/en/apps/using-github-apps/reviewing-and-modifying-installed-github-apps) for repository access and permissions. Show webhook health separately from model authentication.                                                                                                                                                                                                                                                                                                |
| Issue trackers | For configured [Linear, Trello and It's a Plan connections](connectors.md), link to the appropriate workspace settings and verify read access to the selected team, board or project. Keep publishing permission separate.                                                                                                                                                                                                                                                                                                       |
| Notifications  | For [Slack, Mattermost and webhook delivery](gateway.md#operate-and-recover), show the last delivery status and configuration instructions. Treat webhook URLs as secrets. Require confirmation before sending a test message.                                                                                                                                                                                                                                                                                                   |

Restrict these controls to authenticated administrators on loopback or an SSH tunnel. Require same-origin requests with short-lived authorization for changes. Display the scoped account name, active routes, order and last sanitized failure. Label billable tests explicitly and use synthetic input. Never put device codes in URLs, activity history or GitHub comments.
