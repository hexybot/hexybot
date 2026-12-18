# HexyBot roadmap

**Current focus** — Verify the [review preview](docs/review.md) on live, authorized provider accounts and a disposable private pull request. Each milestone ends in a demonstration someone outside the project can repeat. Dates follow working evidence.

| Stage                  | Deliverable                                                                      | Ready when                                                                                                      |
| ---------------------- | -------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| Foundation · available | Project checks, contribution forms, runner calculator and design specifications  | A clean clone passes the documented checks without credentials                                                  |
| M0 · preview           | Offline staged-change preview                                                    | A developer can see included files, exclusions and budget with no model call or changes to Git state            |
| M1 · preview           | Local review and pinned GitHub Action                                            | A fresh repo gets one accurate advisory comment from one authorized request                                     |
| M2                     | Issue triage, code-owner decisions, review quality and maintenance reports       | The bot challenges weak proposals constructively, suppresses duplicate work and exposes incomplete coverage     |
| M3                     | Verified drafts for issues, upstream improvements, dependencies and CI           | Every published patch matches a verified tree and current authorization. Replays do not create duplicate drafts |
| M4                     | Additional ACP agents, optional App, multi-tracker intake and scoped cloud tools | Two installations with opposing policies can run concurrently and pause or resume independently                 |

## Next three changes

1. **Live verification.** Verify Codex login and refresh, a Command Code key and a separate OpenAI key using synthetic changes. Record redacted results and failures.
2. **Pilot install.** Install the SHA-pinned workflow in a private pilot repository. Verify one paid request, one advisory comment and no publication after permission or revision changes.
3. **Review quality.** Compare results on seeded regressions and clean patches. Measure missed findings, unsupported claims and cost before expanding automation.

## How work moves

Use a [task or proposal](https://github.com/hexybot/hexybot/issues/new/choose) to agree on one outcome and what would prove it. Link the implementation PR. Include before-and-after evidence, verification, costs and rollback. Mark a feature available only when a clean install demonstrates it. [Contribution guide](CONTRIBUTING.md) · [Detailed backlog](docs/implementation-plan.md)

A dashboard, hosted service and automatic merging are outside the first release. A deployment must remain useful with just GitHub and its own model account.
