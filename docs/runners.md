# Spend fewer GitHub Actions minutes

## Choose where jobs run

1. **Start on GitHub.** No setup is required. [Standard GitHub-hosted runners are free for public repositories](https://docs.github.com/en/billing/concepts/product-billing/github-actions).
2. **Bring one machine.** For trusted private jobs, [connect a VPS, DigitalOcean Droplet or spare Linux server](vps.md). Install the official runner once and choose its label. No provider account integration is required.
3. **Use a managed runner.** If you prefer disposable workers without maintaining a server, compare [Blacksmith](https://docs.blacksmith.sh/introduction/quickstart) and [InstaBox](https://instabox.sh/docs/ci) on actual builds.

On metered private repositories, [GitHub rounds each job up separately](https://docs.github.com/en/billing/reference/actions-runner-pricing). A VPS usually costs money even when idle. Compare the total cost per successful job, including retries, storage, transfer and maintenance.

### Available in this repository now

The [Checks workflow](../.github/workflows/checks.yml) runs read-only checks on Node 24 and Node 26. All PR checks use `ubuntu-latest`. Trusted main pushes and manual runs on main may use an alternate runner for the Node 24 job. After registering the runner or connecting a provider, set **Settings → Secrets and variables → Actions → Variables → New repository variable**. Name it `HEXYBOT_CI_RUNNER` and use one label.

| Value                               | Result on trusted main                                                 |
| ----------------------------------- | ---------------------------------------------------------------------- |
| Unset                               | `ubuntu-latest`                                                        |
| `hexybot-vps`                       | [Your private Linux server](vps.md) with that custom label             |
| `blacksmith-2vcpu-ubuntu-2604`      | Blacksmith’s documented Linux example                                  |
| `instabox-medium`                   | An InstaBox Linux machine                                              |
| Another provisioned Linux x64 label | A compatible runner with Bash, Git and current Actions runtime support |

Use the exact label advertised by your installation. A mistyped or offline label may leave work queued. Delete the variable and cancel the affected run before retrying on GitHub. Use a reviewed workflow edit for runner groups or multi-label selectors. Never derive a runner from an issue, fork or user-controlled job input.

A PR can propose changes to workflow YAML. Enforce [runner access restrictions](https://docs.github.com/en/actions/reference/security/secure-use) at the provider or organization boundary. Never attach a persistent privileged runner to untrusted public work. Restrict persistent runners to trusted private work. Use disposable machines for untrusted jobs and verify network, storage, credential handling and cleanup. Do not assume a fresh VM protects credentials within one job.

For larger teams, an administrator can map the same label to a pool of temporary machines. Teams already running Kubernetes can use the optional [ARC example](arc.md). Providers that require dynamic job labels or multiple selectors need their own reviewed workflow. HexyBot does not create or manage cloud accounts.

### Compare providers before switching

Use the same commit, Node version and lockfile. Measure cold and warm installs, queue time, execution time, failed attempts, cache transfer and invoice cost for at least ten equivalent trials. Compare median and tail latency and total cost per successful job. Record the price date and allowance. Keep the default if savings do not justify the maintenance or privacy trade-off.

Run the local calculator with elapsed seconds per billable GitHub job.

```sh
npm run minutes -- 8 41 6
npm run minutes -- 55
npm run minutes -- --json 8 41 6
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
