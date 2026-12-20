# Practice on repository history

[Documentation](README.md) · [Strategy comparisons](quality.md#compare-strategies) · [Review reminders](review.md#evaluate-reminders)

Run `node scripts/practice.ts` from a public checkout after [setup](../CONTRIBUTING.md#set-up-once). The example creates a disposable Git repository, tries a fixed validation reminder and removes the repository. Two training failures trigger the experiment. On five held-out changes the fake provider passes one without the reminder and four with it. It still misses the reversed fix, so it does not earn a certificate. No credentials, Docker or network access are needed. Timings vary.

## Prepare a private trial

Use the [fixture](../scripts/practice-fixture.ts) as a working Node 24 driver for the [practice API](../src/practice.ts). Keep the driver, plan and reports outside version control. Each operator should use one trusted local Git root and separate provider sessions, budgets and graders per repository. Never load driver code from the evaluated revision.

1. Pick small, independently understandable changes. Review the first parent and selected revision locally. Inspect the entire selected file on both sides for sensitive material. Only use history approved for the chosen provider. The built-in path and content filters cannot detect every secret.
2. Create a JSON object with positive numeric `ownerId`, `repoId` and 2–100 tasks. Each task needs a unique positive `id`, unique full commit `revision`, one relative file `path`, a `kind` from the table, a [fixed topic](../src/learning.ts), a short `goal` without the solution and a `split` of `training` or `holdout`. Include both splits. Use a separate family of changes for each split. The runner rejects identical or reversed pairs and exact nonempty file overlap between splits. It cannot recognize all equivalent exercises.
3. After independent review, pin the result of `digest(plan)` from [core](../src/core.ts) as `approvedPlanDigest` in trusted configuration. Pin the operator IDs, root, providers, grading rules, guidance and budgets there too. Do not derive approval from an incoming plan. Keep provider version and verifier digest with the private report.
4. Call `await practice(plan, operator)` with the parsed JSON and your trusted configuration. Run on an isolated worker. No GitHub write permission is needed.

| Kind    | Exercise                                                                    | Independent grading                             |
| ------- | --------------------------------------------------------------------------- | ----------------------------------------------- |
| review  | Reverse a known fix into a regression                                       | Match one expected cause and location           |
| clean   | Review a known clean forward change                                         | Every finding counts as noise                   |
| repair  | Restore the file before a fix and ask for a correction                      | Check behavior against hidden tests             |
| feature | Remove the commit's contribution to the file, starting empty for a new file | Reconstruct the requested behavior and check it |

The runner reads regular UTF-8 blobs up to 48 KiB directly from Git. It never switches branches. Reviews require a supported patch with an added line. Coding exercises send the parent file and goal, then allow one retry with the rejected proposal. The historical answer stays with the verifier. Choose a self-contained file or provide its dependencies in the verifier image.

## Connect your provider and verifier

- Supply a stateless `baseline(system, data, signal)` returning `{ text, costMicros }`. Use an approved [review engine](../src/review.ts) with trusted usage accounting. Strip tools and repository access, respect cancellation, enforce a hard provider-side per-call ceiling and count any internal retries. Review calls use HexyBot's findings JSON. Coding calls return plain file contents. Never take cost from generated text.
- Set positive integer `maxCalls`, `maxCostMicros` and `perCallMicros` in one currency. The runner reserves the worst case before inference and rejects missing or excessive charges. `used` and `spent` cover training and both arms. Sandbox compute is separate.
- Supply `matches(id, finding)` from a trusted answer key. Check location and diagnosis. Extra findings, including duplicates, count against the score. Do not accept a line match alone.
- Supply `verify(id, source)` returning a boolean. Require the historical answer to pass and the carved version to fail. For executable checks use `sandboxVerifier(image, ["/check"])` with a locally installed digest-pinned [sandbox image](drafts.md#patch-and-verification). The fixed checker receives the task ID as its last argument and reads `/workspace/candidate`. Keep tests in the image. Isolate candidate execution from the checker and reserve exit 42 for an independently observed regression. Other errors abort the trial. Never execute a proposal on the host.

## Decide what to keep

The default experiment adds fixed reminders for failed training topics to the operator's existing `guidance` list. To test pruning, set `experiment` to `{ kind: "prune", remove: "validation" }` for an existing topic. To compare a different model, specialist or context selection, supply `{ kind: "model", provider: challenger }`, substituting `specialist` or `context` as appropriate. Change one variable per trial.

`add` and `remove` describe the trial. Require `comparison.recommend` before proposing a change. The [paired comparison rules](quality.md#compare-strategies) require at least five held-out tasks and reject individual regressions or increases in aggregate time or cost. Losing a first-pass success to a retry also blocks a recommendation. Repeat trials to check timing variation. Review each outcome before approving a scoped reminder or editing documentation. Nothing changes production settings, permissions or repository files.

Each arm's advisory certificate requires all four kinds, five or more held-out tasks, every task passing and at least one successful recovery. A perfect first pass leaves recovery untested. Inspect first-pass counts, recoveries and cost per verified task separately. The certificate describes this sample only and grants no authority.

Use `retrospectives` to identify misses, noise and failed verification. The private `regressionPlan` turns failed candidate tasks into training entries. Restore goals from the approved plan by ID, choose fresh held-out cases and review the new digest. Never reuse those training cases to claim a held-out improvement. Reports include paths and revisions. Keep them within the same tenant.
