# Hexybot

Hexybot is a planned code reviewer for staged Git changes and GitHub pull requests. It will use the same Pi-powered reviewer in both places, so you can check a change before pushing and ask for a second look after opening a PR.

**Status** — Planning. The CLI and GitHub integration are still to be built. The examples below show the intended interface.

## Review a change

| Where | Command | Expected result |
| --- | --- | --- |
| Terminal | `hexybot review --staged --dry-run` | Preview the files, omissions and model destination without sending code. |
| Terminal | `hexybot review --staged` | Review only the staged diff and print findings with file and line references. |
| GitHub PR | `/hexybot review` | Ask for one advisory comment tied to the reviewed commit. |

A useful finding explains what can fail, points to the changed line and suggests a way to reproduce or fix the problem. Every review should say what it skipped.

## First release

- Start locally with synthetic changes and a fake model. Add live reviews after the developer chooses a provider. A remote provider receives the selected diff.
- Keep the reviewer read-only. It will have no shell tools and will never run code from the change. A separate GitHub job can post the review.
- Let personal projects and teams choose their own credentials, budgets and access rules. Optional project settings live in `.hexybot/config.json`.

See the [implementation plan](docs/implementation-plan.md) for the design, test cases, rollout criteria and roadmap.
