# HexyBot roadmap

**Current focus** — Make the first review useful on a laptop, then make that same review easy to install on GitHub. Each milestone ends in a demonstration someone outside the project can repeat. Dates follow working evidence.

| Stage                  | Deliverable                                                                      | Ready when                                                                                                      |
| ---------------------- | -------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| Foundation · available | Project checks, contribution forms, runner calculator and design specifications  | A clean clone passes the documented checks without credentials                                                  |
| M0 · next              | Offline staged-change preview                                                    | A developer can see included files, exclusions and budget with no model call or changes to Git state            |
| M1                     | Local review and pinned GitHub Action                                            | A fresh repo gets one accurate advisory comment from one authorized request                                     |
| M2                     | Issue triage, code-owner decisions, review quality and maintenance reports       | The bot challenges weak proposals constructively, suppresses duplicate work and exposes incomplete coverage     |
| M3                     | Verified drafts for issues, upstream improvements, dependencies and CI           | Every published patch matches a verified tree and current authorization. Replays do not create duplicate drafts |
| M4                     | Additional ACP agents, optional App, multi-tracker intake and scoped cloud tools | Two installations with opposing policies can run concurrently and pause or resume independently                 |

## Next three changes

1. **Staged input.** Write temporary Git fixtures for initial commits, partial staging, binary files, renames, sensitive paths and empty diffs. Implement bounded selection and test a dry run with the network disabled.
2. **Review contract.** Validate a fake provider’s findings against the changed lines. Report exact omissions. Prove malformed output cannot become a passing review.
3. **First live route.** Add explicit login and model selection, a synthetic opt-in smoke test, redacted usage and cancellation. Require no paid service for the default suite.

## How work moves

Use a [task or proposal](https://github.com/hexybot/hexybot/issues/new/choose) to agree on one outcome and what would prove it. Link the implementation PR. Include before-and-after evidence, verification, costs and rollback. Mark a feature available only when a clean install demonstrates it. [Contribution guide](CONTRIBUTING.md) · [Detailed backlog](docs/implementation-plan.md)

A dashboard, hosted service and automatic merging are outside the first release. A deployment must remain useful with just GitHub and its own model account.
