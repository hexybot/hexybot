# Hexybot implementation plan

**Goal** — Review a staged change on a developer’s laptop and a pull request on GitHub with the same rules. Let Yoked adopt a reviewed release under its own controls without maintaining a fork.

**Architecture** — One TypeScript package with a local CLI and a GitHub Actions entry point. Both prepare a bounded change set, call the same review function and render validated findings. A separate GitHub job can publish a comment. No hosted service in the first release.

**Tech stack** — Node.js LTS, TypeScript, npm with a lockfile, Node’s test runner, schema validation, Pi’s coding-agent SDK behind one adapter, Octokit for GitHub, and GitHub-hosted runners. Pin exact versions after a clean-install smoke test.

**Project home** — [hexybot/hexybot](https://github.com/hexybot/hexybot) is a private repository in the [Hexybot organization](https://github.com/orgs/hexybot/repositories). The CLI, review engine and GitHub integration share one release. Personal projects and Yoked are independent consumers.

## 1. Who this is for

A developer should be able to use Hexybot on a side project before opening a PR, without a GitHub installation, organization account, ticket tracker, or running service. The first team use case is a maintainer asking for a second review on a private PR. The product should remain useful if Yoked never adopts it.

| Decision | Personal use | Yoked pilot |
| --- | --- | --- |
| Where it runs | Local CLI, then one private GitHub repository | One approved private repository in the organization |
| Who can request reviews | Local user or explicitly allowed GitHub owner ID | Named maintainers with current write access |
| Model access | Personal key, explicit provider and model | Separate approved provider account, model allowlist and spend limit |
| Instructions | Optional user preferences and trusted project guidance | Reviewed team policy and repository instructions in the organization |
| Output | Terminal or JSON, optional PR comment | One advisory PR comment and minimal run metadata |
| Writes and memory | Off by default | Off until separately approved and tested |
| Distribution | Local CLI or a reviewed release copied into a private personal repository | Internally reviewed copy of a release, pinned by the organization |

Keep Yoked prompts, credentials, customer data, Linear mappings, Slack channels, repository names, and review fixtures out of the general repository. Use synthetic fixtures. Manage billing, identity and data retention separately for each installation. Before a team pilot, agree on permitted internal use and who maintains the team’s installation. Defer any public license or publication decision.

**Rule for adding features.** If a request changes who may act, what data may leave, or where a result goes, express it in deployment policy or an adapter. Add functionality to the shared review engine when it improves the actual review. There should be no company-name check in the runtime.

## 2. First useful experience

### Before pushing

Proposed command contract, illustrated with a synthetic change.

```console
$ hexybot review --staged --dry-run
2 files selected, 1 excluded by policy. No model call.
$ hexybot review --staged
Reviewed 2 files. Skipped 1 excluded file.
High  src/pagination.ts:42  The first record is skipped when offset is zero.
      The new fallback treats 0 as absent. Test the first page with offset=0.
```

Read the staged diff only. Never read the contents of untracked files, unstaged edits or user credentials as review context. Disable external diff and text-conversion helpers. Treat local Git and the local repository as trusted to generate the diff. For an unfamiliar repository, accept a supplied patch via stdin outside its working tree. Keep the local working tree and index unchanged.

`--dry-run` shows selected paths, omissions, approximate input size and the configured destination before sending anything. Require an explicit model selection before the first live run. Local refers to where the CLI runs. A remote model still receives the selected change. Support `--json` for scripts. Return 0 for a completed advisory review, 1 for operational failure and 2 for invalid invocation or policy. No paid provider is needed for fixture tests.

### After pushing

On an open same-repository PR against the default branch, an authorized user posts a new top-level comment containing only `/hexybot review`. Use a slash command so a personal installation needs no registered bot handle. The first publisher uses the workflow identity. Reserve an actual bot mention for a later GitHub App.

A useful reply states the reviewed head SHA, coverage and omissions, then at most five findings in order of impact. Each gives a changed file and line, a concrete failure condition, evidence and a suggested test or fix. Skip style opinions, speculative claims and generic praise. When evidence is insufficient, say what could not be assessed. A partial review never implies that the whole PR passed. No approvals, merge decisions or blocking checks.

**Out of scope for v0.1** — Automatic review on every push, forks, public repositories, inline replies, arbitrary instructions in comments, shell tools, execution of target code, branch writes, durable sessions, dashboards, chat integrations, and multiple agents.

## 3. What to reuse

- **Pi SDK.** Start with the [explicit resource loader example](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/examples/sdk/12-full-control.ts). Use in-memory settings and sessions, an empty tool list and no automatic discovery of extensions, prompts, skills or context files. Verify these properties against the pinned version. Keep SDK types inside one module. If the SDK cannot enforce the one-call limit, use Pi’s lower-level model interface for the review adapter.
- **Existing actions.** Borrow workflow ideas from [shaftoe’s action](https://github.com/shaftoe/pi-coding-agent-action), which automatically trusts the checked-out project. Borrow the thread model from [cv’s durable threads](https://github.com/cv/pi-action/blob/main/docs/threads.md) only if follow-ups prove useful. Its [security notes](https://github.com/cv/pi-action/blob/main/docs/security.md) explain who can read stored conversations and files. Persisting threads also requires contents write access.
- **Decision.** Call Pi directly so the local and GitHub commands can share the same reviewer and keep publication separate. Do not build an agent loop, fork either project, or ship a general-purpose Pi wrapper. A thin Actions entry point should do only the work needed to run Hexybot.

## 4. Boundaries and execution

```text
Local staged diff or patch ──┐
                             ├─ filter and bound ─ Pi ─ validate ─ terminal or JSON
GitHub gate and PR snapshot ─┘                              └─ separate publisher
```

### Trusted inputs and settings

1. Define non-overridable safety limits in the release. A trusted deployment selects allowed repositories, requesters, model destinations and maximum spend. Reject missing deployment authorization on GitHub.
2. Load optional `.hexybot/config.json` and a length-limited `AGENTS.md` from the trusted default-branch commit. Locally use committed HEAD for project settings and explicitly chosen user preferences outside the checkout. Never load configuration from the change under review. In patch-only mode use no project settings.
3. Repository configuration can reduce limits, add excluded paths and choose among permitted output styles. It cannot enable tools, change the provider endpoint, authorize a user, supply credentials or expand permissions. Reject unknown fields. Treat instructions as guidance, never as authority.
4. Model input contains selected textual hunks and minimal trusted instructions. Exclude binary, generated, vendored and sensitive files before serialization. Check both paths on renames. Drop suspected secret-bearing hunks, report omission counts, and fail closed on malformed or oversized input. Filtering cannot guarantee removal of every secret. Only use a provider approved to receive that repository’s code.

Example project configuration for the first release, with deliberately small limits for the pilot.

```json
{
  "version": 1,
  "review": {
    "exclude": ["generated/**", "vendor/**"],
    "maxFiles": 20,
    "maxInputBytes": 65536,
    "maxFindings": 5
  }
}
```

### Review contract

Start with a single narrow interface in `src/core/types.ts`. Both hosts pass already filtered hunks. The adapter owns credentials and cancellation. The renderer receives only validated findings plus coverage computed by the host.

```ts
export type ReviewInput = Readonly<{
  hunks: readonly { path: string; patch: string }[]
  guidance: string
  maxFindings: number
}>

export type Finding = Readonly<{
  path: string
  line: number
  impact: 'high' | 'medium' | 'low'
  failure: string
  evidence: string
  suggestion: string
}>

export interface ReviewProvider {
  review(input: ReviewInput, signal: AbortSignal): Promise<unknown>
}
```

The raw response is deliberately unknown. Validate against a strict object containing a single `findings` array before constructing any `Finding`. Require a positive new-side line number on an added line. Omit deletion-only files in the first release and disclose that limitation. The provider never selects a repository, PR, command or destination.

### GitHub job design

Use [new issue comments](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#issue_comment) with the workflow on the default branch. Apply [job-level permissions](https://docs.github.com/en/actions/reference/workflows-and-actions/workflow-syntax#jobsjob_idpermissions) and [GitHub’s secure use guidance](https://docs.github.com/en/actions/reference/security/secure-use). Begin with an empty workflow permission set. Pin each external action to a reviewed full commit SHA.

| Job | Access | Responsibility |
| --- | --- | --- |
| Gate and prepare | Contents and pull requests read, no model key | Validate event, actor and repository. Fetch trusted settings and immutable comparison data. Filter the diff. |
| Review | No repository scopes, one model credential | Consume only the prepared input. Call Pi once. Return a size-limited structured result. |
| Publish | Pull requests write for commenting, no model key or contents write | Recheck actor and PR, compare SHAs, validate findings against trusted metadata and render one comment. |

- Protect the default branch and workflow definitions. Use trusted packaged code only. No PR checkout, dependency install from the target, raw shell interpolation of event text, shared writable cache, or general secret inheritance. Run each job on a fresh hosted runner. Use a protected environment restricted to the default branch for the model key where supported. Confirm that other workflows and branches cannot retrieve it before enabling paid runs. Review who can change workflows and access secrets before onboarding any repository.
- Accept only a newly created command by a human whose immutable user ID is allowed and whose current access permits it. Check original author, triggering actor on reruns, repository ID, PR state, base branch and head repository. Ignore bots, edits, ordinary issues, quoted commands and unknown commands. Deny on lookup failure. Disable paid reruns in v0.1. Request a new review with a fresh comment.
- Bind the request to repository ID, PR number, comment ID, base SHA, head SHA and policy digest. Fetch the comparison by immutable SHAs, detect pagination and missing patches, and recheck the PR after collection and before publication. Mark unsupported changes as omitted. Stop on inconsistent snapshots. Default to one active review per PR. Do not promise FIFO processing of bursts.
- Keep routing metadata outside model control. Send bounded inputs and results through same-run artifacts with the shortest practical retention, scoped to the producing job and validated by ID and digest. Treat artifacts as readable by repository readers. No raw diff in logs or job summaries. Reject oversized, unexpected or executable artifact contents. Use synthetic canaries to check logs and artifacts.
- Validate every returned path and line against a changed-line map from preparation. Reject unknown severity, duplicate findings, unexpected fields, arbitrary links and oversized text. Escape markup, mentions, images and hidden comments. Build links solely from trusted GitHub metadata. Recheck freshness and skip stale results. Use a deterministic comment marker per request, verify bot authorship, and reconcile before retrying a failed post.
- Start with one request, a 2,000-token output ceiling and a five-minute job timeout. Disable automatic model retries. Check the full request against the model context and configured cost bound before sending. Use provider-side account limits where available. Timeouts and estimated prices alone cannot enforce a hard monthly cap. Do not turn on unattended runs without an enforceable spend limit.
- Log request ID, release, model, duration, token usage, estimated cost, coverage and outcome only. Distinguish no findings, incomplete coverage, stale input, refusal, timeout and provider failure. If the publisher fails, expose the failure in Actions without rerunning inference automatically.

## 5. Implementation sequence

Keep one package until a second consumer requires independent releases. Each checkbox is a separate testable change. Add the failing fixture first, then the smallest implementation. Commit each green group. Paths are relative to the repository root. The commands below are acceptance checks for the planned implementation.

### A. Offline foundation

- [ ] Expand `README.md` with setup instructions. Create `AGENTS.md`, `SECURITY.md` and `docs/decisions/001-scope.md`. Document the data flow, version policy and no-write guarantee. Include a dry-run example.
- [ ] Create `package.json`, `package-lock.json`, `tsconfig.json`, `.gitignore` and `.github/workflows/ci.yml`. Define `build`, `typecheck`, `test` and `test:dist` scripts. CI must run without keys. Ignore local credentials and generated review data.
- [ ] Define `src/core/types.ts` and `src/core/schema.ts`. A request contains a trusted snapshot, selected hunks and limits. The model returns findings only. Coverage and identities come from the host. Test invalid paths and unrecognized fields in `test/schema.test.ts`.
- [ ] Implement `src/core/policy.ts` and `schema/config.json`. Test absent, narrower, wider, malformed and unknown settings in `test/policy.test.ts`. Verify no repository can add destinations or permissions.
- [ ] Build `src/core/changes.ts` and `test/fixtures/patches/`. Cover deletion, rename, Unicode, binary, secret-like values, oversized changes, missing hunks and empty input. Assert the exact serialized input passed to a fake model.

**Exit** — A clean checkout passes the following checks offline after dependency installation. The fake provider sees no excluded content.

```sh
npm ci
npm run typecheck
npm run build
npm test
```

### B. Personal CLI and live review

- [ ] Implement `src/core/review.ts`, `src/core/render.ts` and `test/review.test.ts` using a fake provider. Render JSON and terminal output deterministically. Strip terminal control characters. Never let invalid output become a clean review.
- [ ] Add `src/cli.ts`, `src/local/staged.ts` and `test/cli.test.ts`. Use temporary Git repositories with staged and unstaged versions of the same line. Assert exact input, unchanged index and worktree, and zero network calls for dry runs.
- [ ] Add `src/agent/pi.ts`, `prompts/review.md` and `test/pi.test.ts`. Pin one SDK version and configure one explicitly selected model. Verify a malicious fixture cannot activate local resources, call tools or trigger a second request. Simulate timeout, refusal, malformed JSON and an unavailable provider.
- [ ] Add `test/fixtures/review/` with seeded regressions and clean changes. Run one opt-in live smoke test on synthetic input with a personal key. Inspect the actual payload and cost. Do not send a private diff before confirming the destination.

**Exit** — The first command below previews the staged selection without a key. The second produces valid JSON on a configured live run. Neither alters the repository.

```sh
node dist/cli.js review --staged --dry-run
node dist/cli.js review --staged --json
```

### C. Personal GitHub pilot

- [ ] Add `src/github/gate.ts` and `test/github/gate.test.ts`. Replay synthetic allowed, unauthorized, bot, fork, edited, replayed and issue events. Denied events must never start a paid job.
- [ ] Add `src/github/prepare.ts` and `test/github/prepare.test.ts`. Simulate permission loss, pagination, moved heads, missing patches and a PR changing its own policy. Verify only trusted settings take effect.
- [ ] Add `src/github/publish.ts` and `test/github/publish.test.ts`. Simulate duplicate deliveries, a stale base, a forged marker, unsafe Markdown, and a post that succeeds before the connection drops. Expect at most one bot comment for the request.
- [ ] Bundle the three fixed entry points under `dist/actions/` with thin manifests under `actions/{prepare,review,publish}/action.yml`. Add `examples/github/review.yml` and `test/distribution.test.ts`. Verify packaged code runs without a target checkout, source tree or dependency installation.
- [ ] Tag a reviewed pilot build. Copy its action bundles into a private personal sandbox, record the upstream commit and checksums, and pin the copied actions to the destination commit SHA. Start with fake output, then one synthetic paid review. Inspect actual job permissions, logs, retained artifacts, stale-run behavior and rollback. Record results in `docs/pilot.md` without real patches.

**Exit** — Run `npm run test:dist`. Rebuild and run `git diff --exit-code -- dist/actions` against committed bundles. Verify one allowed command produces one useful comment, a forbidden command makes no provider call and disabling the workflow stops new runs.

### D. Yoked pilot

- [ ] Write `docs/install.md`, `docs/upgrade.md` and `docs/rollback.md`. Include an owner, key rotation, incident response, release digest, permission checklist and uninstall steps.
- [ ] Confirm code-sharing rights, provider retention, repository visibility, Actions policy and spending controls with Yoked. Review the release source and rebuild inside an organization-controlled repository. Record upstream commit and bundle hashes. Do not give team workflows a personal access token to download private source.
- [ ] Keep team settings in the organization. Install in one low-risk repository with a separate key and a short allowlist. Re-run the denial and publication tests using synthetic changes. Verify neither installation can read the other’s configuration, state or billing credentials.
- [ ] Collect feedback on ten real reviews per pilot. Log accepted, incorrect and duplicate findings, missed known issues, latency and estimated spend. Keep the evidence inside each deployment. Revisit the scope before expanding.

[GitHub’s organization sharing setting](https://docs.github.com/en/actions/how-tos/reuse-automations/share-with-your-organization) covers private repositories within the Hexybot organization. Personal repositories and Yoked sit outside that scope. For each pilot, import a reviewed release under the destination owner, verify its checksums and update it through reviewed PRs. Keep deployment settings separate from the release. If Hexybot becomes public, reassess direct consumption by commit SHA.

**Suggested pilot gates** — All authorization, isolation and stale-result tests pass. Seed ten small regressions and five clean patches. Aim to catch at least eight regressions with no high-impact false alarm on the clean set. For the real pilot, target at least 70% actionable findings among rated findings, reporting sample size and misses separately. Agree a per-review cost ceiling before the first paid run. We will measure these targets during the pilots.

**Rollback** — Disable the caller workflow and cancel active runs. Revoke the affected credential if exposure is suspected. Remove retained artifacts and misleading comments where practical. Restore the last reviewed SHA only after testing. Local users can remove the CLI and its configuration independently.

## 6. Roadmap after two pilots

| Order | Capability | Evidence needed before starting |
| --- | --- | --- |
| 1 | Read-only explanation of a selected change, then issue planning | Users repeatedly ask for context the review omits. Define bounded context sources first. |
| 2 | Follow-up on a specific review | Repeated requests lose useful context. Try explicit references to prior published findings before adding storage. |
| 3 | Dedicated GitHub App and draft fixes | Maintainers want a distinct identity or accept enough suggestions to justify writes. Pass a separate write-path security review. |
| 4 | Issue-to-draft-PR and test generation | Draft fixes reliably pass isolated checks. Require explicit issue scope and human review. |
| 5 | Scheduled investigations, Linear or Slack | A named team owner can point to recurring work and approve data access, costs and destinations. |

**If memory becomes necessary**, store short, inspectable summaries keyed by deployment, repository ID, thread and reviewed SHA. Reauthorize every turn. Expire on policy changes, define deletion and retention before launch, and test cross-repository isolation. Do not persist raw transcripts or working trees by default.

**If writes become necessary**, have a credential-free worker propose a patch, validate paths and size, and test it in an isolated disposable environment without secrets. Reject workflow, policy, credential, symlink and submodule changes initially. Review downstream CI triggers before pushing any generated code. Require explicit approval tied to the patch digest and base SHA. A separate trusted publisher may use a [repository-scoped GitHub App installation token](https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/generating-an-installation-access-token-for-a-github-app) to create a fresh branch and draft PR. No direct push to the default branch, force push, approval, merge or deployment. Verify normal CI runs on the draft.

**Planning allowance for one engineer** — Budget 2–4 focused days for A and B, 2–4 more for C, and 1–3 for D’s packaging and setup. Allow separate calendar time for review samples, organization approval and any security remediation. Re-estimate after the CLI smoke test. No estimate for autonomous writes until the isolation design is tested.

## 7. Next steps

1. Build the offline foundation in `hexybot/hexybot`. Keep public distribution and licensing undecided.
2. Exercise the CLI with synthetic fixtures. Choose one personal model and maximum spend only when ready for a live test.
3. Add the personal GitHub workflow when the CLI earns repeat use. Choose a Yoked pilot repository with its maintainers after the personal trial.
