# ACP advisory review

Use an operator-installed Agent Client Protocol (ACP) v1 agent to review
staged changes from the HexyBot checkout. Copy [the example profile](../examples/agents.json)
to a trusted location outside the reviewed repository. Set the absolute
`executable` path and replace the placeholder `sha256` with the verified
lowercase SHA-256 of the executable. Use `args` for any fixed launch arguments.

```sh
node dist/cli.js review --staged --acp /path/to/trusted.json
```

Keep the executable, its dependencies and the profile under operator control.
The digest checks the executable before each launch. Keep the installation
read-only to the workload so it cannot change between verification and launch.
The subprocess starts in a temporary empty directory. The environment is empty
by default. Use `envAllowlist` for individual host variables. Set
`"proxyProfile": "fast"` in the local ACP configuration to map the
[proxy variables](providers.md#per-provider-proxies) for `HEXYBOT_ACP_FAST_`
to their standard names. Those values override matching allowlisted names.
Use a dedicated agent identity if authentication is required.

The client uses [ACP v1 initialization](https://agentclientprotocol.com/protocol/v1/initialization)
and opens a fresh session with no MCP servers by default. It sends the review instructions
and staged diff as text. It declines all permission requests, advertises no
client filesystem or terminal capabilities, and accepts replies only from a
completed prompt turn. The review engine validates the findings before use.
[ACP prompt turn](https://agentclientprotocol.com/protocol/v1/prompt-turn)

The default deadline is 60 seconds. Set `timeoutMs` to an integer from 1 through
90000 to override it. The connector caps total protocol output at 256 KiB and
reply text at 48 KiB. On interruption it sends session cancellation if a
session exists and terminates the child. It attempts process-group cleanup on
Unix and falls back to direct-child termination when group signals are
unavailable.

An empty working directory and restricted environment limit what HexyBot passes
to the subprocess. The agent runs with the host account's OS permissions and may
read user configuration, launch subprocesses or access the network on its own.
Use an operator-controlled isolated runtime for filesystem, process and network
restrictions. Review diffs may be sent to the agent's configured model service.

## Resume an interrupted review

Use a named session on a local POSIX machine with a private home directory.
If the review stops early, repeat the first command to continue. The second
command discards the local reference and starts over.

```sh
node dist/cli.js review --staged --acp /path/to/trusted.json --session bug-42
node dist/cli.js review --staged --acp /path/to/trusted.json --session bug-42 --restart
```

- The default invocation without a name always starts fresh. Use a different
  name for each task. Run from the same directory on retries.
- Named sessions require an agent advertising
  [session resume or load](https://agentclientprotocol.com/protocol/v1/session-setup).
  HexyBot prefers resume and ignores replayed history during load. It sends
  the original review input again and asks for one complete replacement
  answer. Each retry may incur another provider charge.
- A private directory under `~/.hexybot/acp/` stores an opaque session ID,
  workspace identifier and digest. One writer holds a local SQLite lock.
  The working directory is recreated empty. A changed executable, arguments,
  allowed environment values, instructions or review input blocks reuse.
  An unavailable agent session also stops the retry. Use `--restart` to
  explicitly discard stale state.
- HexyBot clears the reference after validating the findings. A failed turn
  retains it. Restart and cleanup leave the external agent's own history
  subject to its retention settings. Use a dedicated account. Switching
  accounts inside the same agent home may be invisible to HexyBot.

## Delegated reads

With [delegated MCP reads](knowledge.md#delegate-reads-to-agents), HexyBot
passes one session-local server on new, load and resume. Agents advertising
HTTP support receive a loopback URL and a temporary bearer header. Other
agents receive a fixed Node stdio bridge to the same endpoint. Keep clients
and the gateway on the same host and network namespace. The listener closes
after the turn, including failure and cancellation. Recovery creates a fresh
listener and binds the session to the approved source names.

OpenCode 1.19.6 and Command Code 1.100.0 opened sessions and listed the
synthetic gateway tools over HTTP and stdio. Antigravity 1.6.1 did so over
HTTP. These probes exercised discovery only. Model-driven calls, quota
handling and nested agent behavior still need live certification.

## Compatibility

| Agent                  | Invocation                   | Verification                                                                          |
| ---------------------- | ---------------------------- | ------------------------------------------------------------------------------------- |
| Synthetic Node fixture | Test executable              | ACP v1 exchange, denied client tools, bounds, deadline, cancellation and digest check |
| Antigravity            | `agy acp`                    | Target, pending live verification                                                     |
| Command Code           | `cmd acp`                    | Version 1.100.0 resumed after interruption before prompt and reported a seeded error  |
| OpenCode               | `opencode acp`               | Version 1.19.6 reopened a session across processes without inference                  |
| Codex                  | ACP adapter                  | Target, pending live verification                                                     |
| Claude Code            | Claude Agent SDK ACP adapter | Target, pending live verification                                                     |
| DeepSeek Harness       | Harness ACP server           | Target, pending live verification                                                     |

See [runtime compatibility targets](runtime.md#acp-compatibility-targets) for
agent-specific checks.
