# HexyBot implementation plan

> This is the original target design and acceptance checklist. See the [current implementation and outstanding pilot gates](../ROADMAP.md) for the features available today. Use the [installation guide](gateway.md) for working App settings and commands.

The next implementation slice is a GitHub-only handoff from an approved issue to a verified draft and a current-revision review decision. Use the [handoff pilot](handoff.md) to identify what needs to persist across attempts. Start with GitHub's issue, PR, checks and reviews, plus existing verification receipts. The gateway retains its own queue and checkpoints. Add shared state only after a pilot demonstrates which decision cannot be reconstructed.

For later slices, reuse guided setup for capability evidence, the operator dashboard for needs-attention items, approved reminders for repository learning and recipe digests for read-only reports. Evaluate one provider or external agent at a time on representative tasks. Treat each addition as a separate change with an observable outcome, acceptance criteria and rollback.

**Goal** — Give individuals and organizations a bot that can review, investigate, implement, test and open a pull request in their own environment. Let maintainers delegate routine work in advance and keep control over meaningful decisions.

**Architecture** — Use one typed task runner from a local CLI, a public GitHub Action and, later, an optional self-hosted GitHub App. A policy evaluator bounds each task. Pi or an external agent proposes work. Separate deterministic components verify and publish it.

**Tech stack** — TypeScript on Node.js 24, Bun, pnpm or npm, schema validation, a single test runner, GitHub REST, Pi SDK, optional ACP client and MCP connectors. Start with disposable GitHub-hosted jobs and local files. Introduce a durable queue, transactional store and secret broker when operating the App. Avoid a mandatory HexyBot service.

**Status** — Proposed design and acceptance tests. The [review preview](review.md) includes a buildable CLI and standalone Action. Unchecked items include remaining verification or design work. Publish source and release runnable builds separately. The [HexyBot Community License 1.0](../LICENSE) covers project code. Review third-party redistribution terms before shipping binaries.

## 1. Product boundaries

| Installation    | First success                                                                     | Where authority lives                                                              |
| --------------- | --------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| Individual      | Preview a staged review offline, sign in, get a useful finding                    | Local profile, explicit workspace trust and OS credential store                    |
| Repository      | Install a SHA-pinned workflow and get one response to `/hexybot review`           | Protected workflow, repository identity, named secrets and install policy          |
| Organization    | Give ten repositories the same rules while allowing a stricter service to opt out | Organization-controlled policy revision, runner group, provider account and budget |
| Self-hosted App | Assign a ticket, receive a tested draft PR, resume from a question on another day | Installation-scoped grants, signed event gateway and durable state                 |

Personal and team installations must run the same release without sharing keys, state, prompts, graph indexes, caches or spending. No global account, shared model key, telemetry endpoint or worker fleet is required. Publish synthetic examples only.

See [issue intake](issues.md), [runner costs](runners.md), [settings and autonomy](configuration.md), [task playbooks](playbooks.md), [runtime and efficiency](runtime.md) and [integration contracts](integrations.md). These are specifications for the milestones below.

## 2. One job from request to result

```text
CLI / GitHub event / schedule / signed ticket event
        ↓
authenticate → deduplicate → authorize → snapshot → reserve budget
        ↓
gather approved context → choose task and engine → propose result
        ↓                                  ↘ needs_input → persist → exit
validate finding or patch → isolated checks → evaluate publication policy
        ↓
comment / draft PR / private report → notification outbox → audit receipt
```

1. Authenticate outside the model. Resolve installation, repository, requester and actor independently of the prompt. For scheduled work use a dedicated principal and an allowlisted schedule. A task cannot confer authority on a child.
2. Resolve a trusted configuration revision, base and head commit, task version, input classification, allowed destinations and budget. Hash these inputs. Store the triggering delivery ID separately from the semantic task key so retried events and duplicate connectors converge.
3. Give the model a bounded evidence set. Treat untrusted diffs, tickets, instructions in untrusted branches, tool results and logs as data. No direct access to secrets, output channels, protected remotes or general host APIs.
4. Validate all output as untrusted. Keep findings, proposed edits, verification evidence, questions and publication receipts distinct. Only the host supplies identity, coverage, approvals, command results and destination. Verification consumes the exact candidate tree.
5. Revalidate permissions, head, base, policy and spending immediately before a side effect. On drift, mark stale, invalidate approvals and replan with a bounded attempt count. Reconcile an ambiguous API response using the operation ID before retrying.
6. Store a concise receipt with run ID, SHAs, policy/release digest, provider, usage, checks, skipped work and links. Never store raw model reasoning. An operator can stop new work, cancel active jobs, revoke grants, clear state and roll back to a pinned release.

### Proposed contracts

```ts
type Mode = "observe" | "suggest" | "draft" | "maintain";
type Request = {
  id: string;
  tenant: string;
  repoId: string;
  actorId: string;
  task: string;
  base: string;
  head: string;
  policyDigest: string;
  inputDigest: string;
  mode: Mode;
};
type Proposal =
  | { kind: "report"; findings: Finding[] }
  | { kind: "patch"; edits: Edit[]; rationale: string }
  | { kind: "question"; prompt: string; choices: string[]; recommended: number };
type Finding = {
  path: string;
  line: number | null;
  impact: "high" | "medium" | "low";
  failure: string;
  evidence: string;
  suggestion: string;
};
type Edit = { path: string; beforeBlob: string | null; replacement: string | null };
interface Engine {
  propose(
    input: Readonly<Request>,
    context: readonly string[],
    signal: AbortSignal,
  ): Promise<unknown>;
}
```

Schema-check unknown results before conversion. Validate paths, ranges, references, preimages and byte limits against a trusted manifest. A null preimage means create only, a null replacement means delete only, and both null is invalid. Disable deletes initially. Store each operation with a unique composite key of installation, repository, task, snapshot and effect. A given task can have several attempts but only one published result for that key.

## 3. Distribution and trust boundaries

Ship one root `action.yml`. Use the same pinned release with fixed `phase` values in separate jobs. The suggested installer generates a caller workflow and validates it with actionlint. No running installer from the tip of a branch. A root manifest preserves the [single-action metadata layout](https://docs.github.com/en/actions/how-tos/create-and-publish-actions/publish-in-github-marketplace). Evaluate Marketplace requirements separately when the distribution is ready.

| Phase   | Inputs available                                                                             | Only permitted outputs                                   |
| ------- | -------------------------------------------------------------------------------------------- | -------------------------------------------------------- |
| prepare | Event, trusted policy, contents and PR read, optional scoped source read                     | Sanitized snapshot, trusted line map and manifest digest |
| reason  | Selected context and one model route, no repository writes                                   | Structured findings, question or patch                   |
| verify  | Candidate tree, pinned toolchain, no provider credentials or repository token in the sandbox | Exit status, test deltas, immutable candidate digest     |
| publish | Trusted manifest, validated data, minimum target token                                       | One comment or policy-approved branch and draft PR       |
| notify  | Redacted receipt and one named destination credential                                        | Delivery receipt only                                    |

Use an empty top-level permission set. A caller grants only what each job needs. An input flag cannot reduce a token already handed to a process. Never expose publisher credentials to an agent by running both in one job. Split environments and restrict changes to trusted workflow definitions. Do not rely on untrusted repository YAML to enforce organization-wide rules against a repository administrator. For that threat model, keep authority and powerful secrets in an external broker.

- Start with [created issue comments](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#issue_comment) on same-repository PRs targeting the default branch. Ignore bots, quoted commands, edits and unauthorized reruns. Verify original and current actor permissions. Do not check out the PR in a privileged job. Use trusted API data pinned to both SHAs.
- Allow public repositories with explicit maintainer authorization. Default fork mode is off. Later support sanitized diff-only reviews on maintainers’ requests. Never execute a fork with secrets. Eliminate arbitrary shell interpolation, shared writable caches and inherited secrets. Follow [GitHub’s secure use guidance](https://docs.github.com/en/actions/reference/security/secure-use).
- Bind inter-job data to producing job, run, attempt, digest and maximum size. Treat files from untrusted jobs as hostile even when their hashes match. Never execute artifacts. Transfer only content safe for the repository audience, with minimal retention. Use private storage for tickets, sensitive logs, patches or evidence whose readers differ. Keep provider and connector tokens out of persisted context.
- For writes, prefer a repository-scoped [GitHub App installation token](https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/generating-an-installation-access-token-for-a-github-app) minted only by the publisher. Verify downstream checks actually start given [workflow token event behavior](https://docs.github.com/en/actions/concepts/security/github_token). No branch-protection bypass.
- Build on tags from reviewed commits. Pin actions by full SHA. Test clean reproducible bundles, generate dependency inventory and checksums, sign or attest artifacts, verify in an unrelated repository, publish an immutable release and provide downgrade instructions. Never install remote extensions on a user’s first run.

## 4. Implementation backlog in dependency order

Every item is a reviewable change. Begin each with a failing fixture. Tests use deterministic fake providers and synthetic repositories unless a live test is explicitly marked. Proposed paths describe the future implementation.

### M0 — One offline vertical slice

- [x] Extend the development toolchain with `build` and `test:dist` when the first executable ships. No credentials in build or PR tests.
- [ ] Add `src/core/{request,policy,limits,result}.ts` and `schema/*.json`. Test missing policies, narrowing, invalid fields, incompatible combinations, cost reservations and deterministic digests in `test/core/`.
- [ ] Add `src/local/{staged,patch}.ts` and `src/context/filter.ts`. Use temporary Git repos with staged and unstaged versions of the same line. Disable external diffs and text conversion. Handle no initial commit, binary, Unicode, renamed, deleted and excluded files. Read no untracked files.
- [ ] Add `src/cli.ts`, `src/tasks/review.ts`, `src/render/{json,terminal}.ts` and `test/fakes/engine.ts`. Show destinations and exclusions in dry run. Escape terminal control characters. Test unchanged index/worktree and zero outbound traffic.

**Gate** — From a fresh checkout, run `npm ci`, `npm run typecheck`, `npm run build` and `npm test`. Run `node dist/cli.js review --staged --dry-run` without credentials. Exit 0 on advisory completion, 1 on operational error and 2 on invalid input. A failed review must never render as a clean one.

### M1 — Personal reviewer and first public Action

- [ ] Implement `src/runtime/{pi,credentials,usage}.ts`, `prompts/review.md` and two setup guides. Smoke-test one Codex login and one Command Code key separately on synthetic inputs. Test revocation, redaction, timeout, refusals, bad JSON and provider denial.
- [ ] Add `src/github/{authorize,snapshot,comment}.ts`, `src/action.ts`, root manifest and `dist/action/` bundle. Start with prepare, reason and publish. Generate `examples/review.yml` with job permissions and exact release SHA. Test partial pagination, changed heads, first-time contributors, bots, duplicate triggers and ambiguous publication.
- [ ] Add `src/cli/{init,doctor}.ts` and `test/install/`. Generate policy and workflow without overwriting an existing setup. Validate on a clean runner without a checkout or local dependencies. Add dry-run previews and uninstall documentation.

**Gate** — Run `npm run test:dist`, `git diff --exit-code -- dist/action` and `actionlint examples/review.yml`. An independent maintainer can install in a new repo from the README. One authorized request yields one comment. Denied events trigger zero paid calls. Check real permissions, artifact readers and logs. Release as a review-only preview.

### M2 — Review quality, triage and economics

- [ ] Add `src/issues/{intake,proposal,owners,decisions}.ts`. Test reporter limits, scoped automatic rules, owner verification, cancellation, stale decisions and no duplicate jobs. Use the [automation scenarios](examples.md) as acceptance tests.

- [x] Ship deterministic diagnostics, generic finding imports, diff-grounded validation and optional inline comments through `src/quality/`, `src/findings.ts` and `src/github.ts`. Evaluate on seeded and clean patches.
- [ ] Add `src/context/{budget,reads,search,commands,map}.ts` and `bench/context/`. Measure uncompressed, compact and graph-assisted runs. Do not depend on an external cache for correctness.
- [ ] Add `src/tasks/{ci,dependencies,security,upstream-scan}.ts`. Use read-only event adapters first. Reproduce the blocked-update and diverged-fork fixtures in [playbooks](playbooks.md).
- [x] Extend single-destination status delivery with [filtered feedback routes](integrations.md#configurable-task-feedback). Test Slack, a fake It's a Plan comment adapter and a signed CI webhook together. Verify independent retry and redaction.

**Gate** — Run `npm run test:eval` and `npm run bench:context`. A partial scan identifies its gaps. No credential or private ticket content reaches a public surface. Capture cost and latency per accepted finding.

### M3 — Independent draft PRs

- [ ] Add `src/patch/{apply,validate}.ts`, `src/verify/{sandbox,checks}.ts` and `src/github/draft.ts`. Prove blocked paths, stale inputs, symlinks, unsafe archives, unauthorized egress, token leakage and race conditions fail closed.
- [ ] Add `src/tasks/{fix,implement,upstream-port}.ts`. Reuse one verifier across tickets, dependency fixes, CI repairs and upstream ports. Verify result against a clean baseline. Add a scoped task lease, retry budget, approval record and kill switch.
- [ ] Add `src/state/{checkpoint,decision,receipt}.ts`. Support signed decision references and fresh resume runs. Make storage mandatory before enabling any feature requiring durable replay protection.

**Gate** — Run `npm run test:sandbox` and `npm run test:publish`. In a disposable installation each supported scenario creates one draft PR, no direct default-branch write. Failed verification, permission loss or changed policy blocks publication. Removing the installation cancels future work.

### M4 — Additional agents and organization services

- [ ] Add `src/runtime/acp/` and `test/contracts/agents/`. Certify one external agent at a time against the same untrusted workspace and cancellation suite. Ship provider compatibility as versioned data.
- [ ] Add `src/connectors/{mcp,linear,itsaplan,trello}.ts`. Verify tenant mappings, inbound signatures, reply identities, redaction and tool scopes. Start with read-only diagnostics and manual task dispatch.
- [ ] Add optional `apps/gateway/`, `src/state/{leases,outbox,ledger}.ts` and migrations. Use one transactional database for deduplication, reservations, decisions and delivery. Test restart during every external effect and concurrent work across unrelated installations.
- [ ] Ship admin commands for config explanation, cost, pending decisions, cancellation, retry, data export, deletion and rollback. Add signed webhook replies or chat interactions only after identity mapping works.

**Gate** — Two organizations run the same version with incompatible policies. Cross-tenant replay, credential substitution, cache mixing, duplicate ticket routing and untrusted replies all fail. Test a 24-hour paused job with a fresh worker and no old credentials.

### Linked work pilot

The [experimental gateway](gateway.md#track-linked-issues-and-stacked-prs)
has polling, draft gates, signed creation previews, independent delivery
records and fixed MCP profiles. Remaining pilot checks follow.

1. [ ] Track an existing [API PR and React stack](orchestration.md#linked-work-across-repositories) read-only. Replay reordered events, a squash merge and a stale green check. Prove the parent stays open.
2. [ ] Add approved prerequisite creation and linking. Crash between writes, recover one issue and reject cycles and unauthorized repositories.
3. [ ] Dispatch eligible steps through existing draft checks. Verify shared prerequisites, cancellation, revoked access and restart after a partial merge.
4. [ ] Pilot [per-step context](integrations.md#task-context-selection) with fake Figma and Worker gateways. Test ambiguous mentions, expired grants, wrong accounts and optional outages before live trials.

## 5. Rollout, measurement and failure recovery

Run offline fixtures → opt-in personal use → disposable public and private Actions repositories → one team in shadow mode → opt-in draft fixes → additional teams. Do not enable all tasks with the first installation.

- Proposed quality floor for preview: detect at least 8 of 10 seeded regressions and emit zero high-impact findings across 5 clean changes. Expand to a held-out corpus spanning supported stacks before default automation. Track actionable findings, omissions, accepted drafts, regressions, time to verified fix, questions per completed task, latency and actual cost. Publish sample counts and uncertainty.
- Mandatory safety gates: zero unauthorized calls, credential disclosures, stale writes, duplicate side effects or cross-installation reads in the adversarial suite. Keep any failing capability disabled. Add a regression fixture for each failure.
- Stop at the narrowest level possible. Disable a task, destination or route, then cancel active leases. Revoke affected credentials, purge sensitive artifacts and invalidate decisions. Revert a bad release by pinning the last verified SHA. Preserve human edits on bot branches and require review before closing or reverting published work.
- Estimate M0–M1 after the authentication and packaging spikes. Estimate M3 only after proving isolation on the target runner. Treat a secure multi-tenant service, new agent certifications and production operations as separate projects.

**First implementation PR** — CLI dry run, strict settings, synthetic change fixtures and the fake reviewer. No credentials, public write permissions, plugin installation or external system needed.

## 6. Reference scenarios for the first end-to-end trials

| Trial                   | Evidence of completion                                                                                                                                                              |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Personal laptop         | A staged regression is caught with a local Codex profile. Dry run makes no model request. Switching to Command Code changes only the selected profile.                              |
| New organization        | A maintainer installs a pinned Action, limits it to one repo and sees identical findings from an approved test route. A contributor cannot trigger spend by commenting.             |
| Existing reviewer       | Imported findings can produce a tested candidate without posting a duplicate review or taking over any existing check.                                                              |
| Diverged fork           | The bot ports one behavior while preserving the local module, demonstrates both upstream intent and local compatibility, and avoids duplicate drafts on the next scan.              |
| Long-running ticket     | The runner exits after asking a single product question. The next worker validates the reply and ticket revision, resumes once and posts one draft link to the authorized audience. |
| Cache and agent failure | A stale graph, missing ACP binary or exhausted account leads to a safe fallback explicitly permitted by policy or a clear blocked state. No silent provider switch.                 |
| Revocation mid-run      | The publisher refuses to push when credentials, membership or policy change after verification. A reviewing operator can explain why from the receipt.                              |
