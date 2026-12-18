# Spend fewer GitHub Actions minutes

## Choose the execution path

For this public project, keep standard GitHub-hosted Linux runners as the default. [Standard public runners are free](https://docs.github.com/en/billing/concepts/product-billing/github-actions). On metered private repositories, [GitHub rounds each job up separately](https://docs.github.com/en/billing/reference/actions-runner-pricing). A cheaper rate is useful only if the whole job costs less after startup, transfer, retries, storage and any provider minimums.

| Workload                                     | Recommended setup                                                                                                                     | Why                                                                         |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| Public project or occasional use             | GitHub-hosted Linux and explicit commands                                                                                             | Simple setup and disposable workers                                         |
| Private team using many minutes              | Compare [Blacksmith](https://docs.blacksmith.sh/introduction/quickstart) and [InstaBox](https://instabox.sh/docs/ci) on actual builds | Existing jobs can select provider labels after onboarding                   |
| Teams already operating Kubernetes           | [Actions Runner Controller setup and smoke test](arc.md)                                                                              | GitHub queues jobs and your cluster runs up to two at a time in the example |
| Private networks or special hardware         | Organization-managed ephemeral runners in a restricted group                                                                          | Control network routes, isolation, architecture and toolchains              |
| High-volume issue intake                     | Optional event gateway for screening, model calls and replies                                                                         | No GitHub job for a duplicate, a question, or a model waiting on a response |
| Verification requiring macOS, GPU or Windows | Use a specific runner only for that test suite                                                                                        | Avoid moving routine tasks onto expensive machines                          |

### Available in this repository now

The [Checks workflow](../.github/workflows/checks.yml) uses one read-only job. All PR checks use `ubuntu-latest`. Trusted main pushes and manual runs on main may use an alternate runner. After connecting the provider to the repository, set **Settings → Secrets and variables → Actions → Variables → New repository variable**. Name it `HEXYBOT_CI_RUNNER` and use one label.

| Value                               | Result on trusted main                                                           |
| ----------------------------------- | -------------------------------------------------------------------------------- |
| Unset                               | `ubuntu-latest`                                                                  |
| `blacksmith-2vcpu-ubuntu-2604`      | Blacksmith’s documented Linux example                                            |
| `instabox-medium`                   | An InstaBox Linux machine                                                        |
| `hexybot-linux`                     | [ARC scale set](arc.md) for a private installation with restricted access        |
| Another provisioned Linux x64 label | A compatible ephemeral runner with Bash, Git and current Actions runtime support |

Use the exact label advertised by your installation. A mistyped or offline label may leave work queued. Delete the variable and cancel the affected run before retrying on GitHub. Use a reviewed workflow edit for runner groups or multi-label selectors. Never derive a runner from an issue, fork or user-controlled job input.

A PR can propose changes to workflow YAML. Enforce [runner access restrictions](https://docs.github.com/en/actions/reference/security/secure-use) at the provider or organization boundary. Never attach a persistent privileged runner to untrusted public work. Limit repository access, require disposable machines and verify network, storage, credential handling and cleanup. Do not assume a fresh VM protects credentials within one job.

These are routing options. Third-party jobs require an account, vendor setup and independent validation. No provider account is provisioned by this repository.

### Compare providers before switching

Use the same commit, Node version and lockfile. Measure cold and warm installs, queue time, execution time, failed attempts, cache transfer and invoice cost for at least ten equivalent trials. Compare median and tail latency and total cost per successful job. Record the price date and allowance. Keep the default if savings do not justify the maintenance or privacy trade-off.

Run the local calculator with elapsed seconds per billable GitHub job.

```sh
npm run minutes -- 8 41 6
npm run minutes -- 55
```

The first example uses three rounded runner minutes. The second uses one. Both do 55 seconds of work. This is an illustration, not a vendor benchmark. The calculator excludes queue time, credits, runner-specific rates, external invoices and model spend.

## Planned runtime optimizations

1. **Filter before allocation.** Limit trigger types, use job conditions for recognizable commands, then authorize live identity before expensive work. Never let a fast string check grant access. For high-volume installs, drop noise in a verified webhook receiver before dispatch. An Action-only install can still spend a short job checking membership.
2. **Keep the easy path small.** Ship a bundled Action. No dependency install, checkout or full history for summary review. Share setup only within one privilege boundary. Never combine model execution with a write token to save rounding.
3. **Eliminate duplicate work.** Use one in-flight analysis per installation, repository, task and PR. Coalesce pushes, skip known fingerprints and [cancel stale read-only runs](https://docs.github.com/en/actions/how-tos/write-workflows/choose-when-workflows-run/control-workflow-concurrency). Serialize writes with leases. Never cancel a publication halfway without reconciling the effect.
4. **Do not hold runners open.** Exit on questions, long retry delays, rate limits or pending approvals. Resume with signed events and revalidate state. Use completion events for checks instead of sleeping. Prefer webhook delivery over scheduled scans. When polling is necessary, batch incremental reads across repos and dispatch only changed work.
5. **Run the minimum correct tests.** Reuse trusted evidence only if tree, toolchain, test plan, policy and provenance match exactly. Start with affected tests. Require full checks when protected areas or uncertainty demand them. Keep release matrices out of doc-only changes.
6. **Cache selectively.** Cache package downloads, compiled dependencies and safe [repository maps](runtime.md). Measure restore cost. Separate trusted and untrusted producers, save only from trusted work and never cache credentials or raw sessions.
7. **Enforce budgets.** Configure maximum job minutes, per-repo daily minutes, concurrency, queue age, retries and task cost. Reserve worst-case capacity before dispatch and settle actual usage. A shared daily ceiling requires a trusted shared ledger. Cap Action-only jobs with timeouts and provider limits. Report overruns separately from model charges.

**Acceptance tests** — A burst of edits produces one current analysis. Ten unrelated comments run no expensive jobs. A paused question releases its runner. A failed notification cannot rerun tests. One cache miss still completes. Under the gateway profile, intake, decisions and notifications consume zero GitHub minutes unless a job is explicitly dispatched. External services still incur their own cost.
