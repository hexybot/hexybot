# Verified draft pull requests

[Documentation](README.md) · [GitHub Actions setup](#run-a-draft-entirely-on-github-actions) · [Gateway setup](gateway.md#enable-verified-drafts) · [Limits](#patch-and-verification)

A draft starts with a goal, an allowed set of files and a fixed check. By default HexyBot runs the check on the original code before asking a model for a patch. It verifies the proposed tree separately and checks the approval again before publishing. A draft still needs human review.

![The owner approves the scope. The base check must pass before the model proposes a patch. The candidate must pass the same check before the final authorization check and draft PR.](../assets/draft-flow.svg)

## Choose the approval path

| Where work starts                                          | How to approve                                                              | What to inspect first                                          |
| ---------------------------------------------------------- | --------------------------------------------------------------------------- | -------------------------------------------------------------- |
| [Manual dispatch](#run-a-draft-entirely-on-github-actions) | Run once with approval blank, then dispatch with the returned digest        | The exact issue, base revision, paths and configured verifier  |
| [Public issue intake](#public-issue-intake)                | For one owner, post `@hexybot approve` on the issue                         | The current request, draft policy and any standing repair rule |
| [Self-hosted gateway](gateway.md#ask-about-an-issue)       | Post `@hexybot approve REF` with the signed reference from the latest reply | The proposed scope, revision and outstanding questions         |

These examples assume one approver and approval mode. See [multiple owners](scenarios.md#issue-and-draft-scenarios) for higher thresholds and [approved exceptions](#owner-approved-exceptions) for a known failing baseline. If someone already owns the task, [check the hold](self-hosting.md#how-to-hand-work-back) before retrying.

### Clarify a bug report

In a [gateway conversation](gateway.md#ask-about-an-issue), a contributor can report a symptom before anyone knows how to reproduce it. Here is a synthetic example with a single owner.

> **Contributor** · When I clear the search box, old results come back.
>
> **HexyBot** · Does that happen if you wait for the search to finish before clearing it?
>
> **Owner** · `@hexybot answer REF Only if I clear it while the request is still running.`
>
> **HexyBot** · I’ll ignore late responses after the search box is cleared and add a test that finishes the request after the field is empty.
>
> **Owner** · `@hexybot approve REF`

Replace each `REF` with the signed reference from the latest reply. The first reply asks for evidence. The second proposes a change. Check the new scope and verification command before approving it.

## Worker API

`draft(options)` in `src/drafts/index.ts` returns the GitHub pull request URL and
the verified Git tree SHA. The caller supplies an approved goal and exact file
allowlist, the repository, the current default-branch commit SHA, a stable hex
task ID, an installation token, the existing review engine, a pinned verifier
image, fixed check arguments, and an abort signal. An injected fetch function
supports offline fixtures.

The caller holds a durable lease for the repository and task, keeps task inputs
and the ID stable on retry, and reserves the `hexybot/draft-*` branch namespace
for this worker. The caller's `authorize()` callback rechecks the approved input
decision, installation permissions, and kill switch before model generation,
each sandbox run, and every GitHub write. The worker needs GitHub Contents and
Pull requests write permissions. Keep tokens current across resumed runs.

## Patch and verification

The engine receives the approved goal and selected UTF-8 file contents with
their preimage blob SHAs. By default its JSON response can replace existing regular files only. The application checks paths, preimages, file modes, encodings and size
limits. It rejects workflow and Git metadata edits, suspected credential paths
and common credential markers in model inputs and edits. Approvals must exclude
sensitive data and files that can weaken the fixed check. Pattern matching
cannot identify every embedded secret.

For existing files the author may return up to 20 ordered find-and-replace
pairs per file. Every match must be unique in the original blob and separate
from the other matches. HexyBot verifies the resulting full files against
the same size limits, preimages and permissions as full replacements.
The initial goal, target files and selected context together must fit 96 KiB.

The worker reads GitHub trees and verifies blob and tree hashes. It supports up
to 2,048 files, 4,096 tree entries, 2 MiB per blob, 32 MiB for the full tree,
and up to 20 approved targets in approval mode (eight in automatic mode) up to 32 KiB each by default. A [tracker scope](sources.md#approve-a-scope-for-one-tracker-ticket) can opt into 48 KiB per target. The complete snapshot must fit
these limits. Only direct sibling symlinks to tracked regular files are allowed, and links cannot be edited. Other links, submodules, unsafe paths, case collisions and truncated
trees are rejected. The verifier sees tracked file bytes directly, without
checkout filters, Git metadata, or fetched dependencies.

Use a dedicated Linux Docker worker with a local daemon at
`/var/run/docker.sock`. Preload the approved digest-pinned image with tools and
any dependencies needed by the fixed check. Trusted images must have no
implicit Docker volumes and must support running as UID and GID 65534. The
worker runs the same argv against independent read-only baseline and candidate
mounts, with networking disabled, temporary storage capped, and CPU, memory,
process and time limits. Both runs must pass by default. The baseline runs before patch generation. A failed check or a moved base stops the draft before a model call. Checks that require modifying the
checkout, access to credentials or external services are outside this verifier's contract. Exit status is the verification
signal. Dispose of a runner if it loses Docker connectivity during cleanup.

### Owner-approved exceptions

In approval mode, list each proposed new file in both `paths` and
`createPaths`. The file must be absent and its parent directory must
exist. A [sparse draft](sources.md#sparse-draft-checks) can create only
explicit `.test` or `.spec` files ending in `.ts`, `.tsx`, `.js` or `.jsx`.
New files use a null preimage and mode 100644. Use simple names
ending in `.ts`, `.tsx`, `.js`, `.jsx`, `.py`, `.rs`, `.go`, `.toml`, `.json`,
`.md` or `.txt`. Never authorize changes to a verifier, its dependencies
or files controlling workflow behavior.

For a reproducible failing baseline set `repairBaseline` to true in
approval mode. Use a pinned verifier whose exit code 42 exclusively
signals the expected regression. A green baseline or any other failure
stops inference. The identical check must return zero on the candidate.
Remove this option after repair. Both options affect the policy revision.
Budget for one GitHub blob read per unique file and check rate limits.

## Publication and replay

Draft tree and commit checks support both 40-character SHA-1 and
64-character SHA-256 Git object IDs.

After verification, GitHub receives only the changed blobs, the resulting tree,
and a single-parent commit. The published tree SHA must match the locally
verified one. The PR description lists changed paths, tested revisions and verifier results without copying prompts or logs. The worker creates the task branch and opens a draft against the
default branch. Normal draft creation never advances an existing ref. A retry can reverify an existing task
branch, finish an interrupted publication, or return the existing pull request,
including one a maintainer has since closed or promoted. A conflicting branch
or unrelated pull request fails closed. On replay, HexyBot ignores text starting with a
recognized Sourcery, cubic or CodeRabbit summary prefix immediately after
the complete current description. Several reviewers can append summaries in
any order. These prefixes do not authenticate a reviewer or supply evidence.
Changes inside the generated description still
stop replay. Use a new task ID for a new decision.

The worker checks the default branch before generation and again during
publication. GitHub provides separate read, ref creation and PR creation calls,
so these checks are not atomic with an external ref update. Failed requests
can leave unreferenced Git objects or a task branch awaiting retry. This module
does not schedule work or persist leases, decisions or receipts.

Run the offline fixtures with `node --test test/drafts.test.ts`. They inject a
synthetic engine, GitHub API and verifier. The [public pilot](https://github.com/hexybot/hexybot/actions/runs/50295295744) ran Docker and published a draft through the installed App.

## Run a draft entirely on GitHub Actions

[Check the pinned revision](review.md#check-the-workflow-version), [enroll the repository](review.md#repository-enrollment) and [check its size](#check-repository-size-before-enrollment).
Set up the [ownership labels and optional follow-up workflow](self-hosting.md)
before enabling GitHub issue drafts. The workflows in HexyBot's own repository also require `HEXYBOT_GITHUB_ISSUES=true`. Check the conditions in the template you copy.

Copy the [pinned hosted workflow](../examples/hosted-draft.yml) into the target
repository's `.github/workflows/`. It runs on a GitHub-hosted Linux runner,
checks out the pinned HexyBot tools and fetches the target repository as Git
objects. Use a small pilot repository that fits the tree limits above.

1. Set the repository variable `HEXYBOT_DRAFT_POLICY` to a JSON installation
   policy. Start with the [example](../examples/installation.json), set
   `enabled` to true and `mode` to `approval`, and provide exact `paths`, a
   digest-pinned verifier `image` and fixed test `check` arguments. Use a trusted
   public image with everything needed for offline verification. Include only
   numeric owner IDs authorized to propose and approve changes. Enable
   `codeOwners` for the same direct-handle checks used by the gateway.
2. Give the installed GitHub App contents and pull requests write permissions
   for this repository. Configure `HEXYBOT_APP_ID` and
   `HEXYBOT_APP_PRIVATE_KEY`. Set `HEXYBOT_DRAFT_MODEL_KEY` for the selected draft
   provider. For repositories where the App only has contents read access, see the installed HexyBot workflow. Its approved job grants contents write to the workflow token and supplies it as `HEXYBOT_GIT_WRITE_TOKEN` only for Git object and ref creation. The App opens the PR, which allows normal PR checks to run. Installation scope comes from the validated policy.
3. Dispatch **HexyBot verified draft** on the default branch with an open issue
   number. Private repositories can also select an [existing QA ticket](connectors.md#draft-from-an-existing-qa-ticket). Leave approval blank. The job summary shows the selected model, paths,
   base, verifier image, number of verification suites, acceptance criterion IDs and approval digest. This run makes no model call and mints no write token.
4. Review the issue and configured scope. Dispatch again with the digest. Any
   change to the issue text, base or policy requires a new preview. HexyBot
   rechecks the maintainer and revision during verification and publication.

A successful run creates a draft PR. The workflow serializes runs for the
same issue. The deterministic draft branch allows a retry to recover work after
branch creation. A failure before branch creation can require another model
call. The manual workflow requires an explicit dispatch by an allowed
maintainer. The separate intake workflow accepts an owner comment.
A single model makes one generation call by default. A configured team can make additional calls. The gateway provides the shared
daily call ledger and pre-publication checkpoints. Keep redeployment and merge
automation in your existing workflows.

Run **HexyBot draft sandbox smoke** in HexyBot's repository to exercise Docker
against synthetic before and after trees with a simulated GitHub publisher.
The smoke test uses no model key or write credentials.

See [repository style](communication.md#repository-style) for how HexyBot formats commit subjects and PRs. See [draft titles, verification summaries and handoffs](communication.md#drafts-ci-and-handoff) for what the reviewer sees. Existing drafts with the previous receipt format can still be resumed.

## Public issue intake

Install the [issue intake workflow](../examples/issue-intake.yml) alongside drafts in GitHub Actions. Set
`HEXYBOT_INTAKE=true` for human-authored issues. The workflow uses the GitHub
workflow token and Node alone to classify form responses, add one missing
`bug`, `enhancement` or `question` label and ask for missing details once on
opening. The bundled forms request their type label directly. Intake checks
the live issue for an existing type label, even if someone added it after
the event. It keeps human labels and title prefixes such as `[Bug]` and
`[Feature]`. See [labels and states](communication.md#choose-labels-and-states).
Set `HEXYBOT_TIDY_TITLES=false` to disable
whitespace cleanup. Keep the standard labels and English
[issue forms](../.github/ISSUE_TEMPLATE/feature.yml) or adapt the rules for your project.
Classification is heuristic. It never grants write access based on a label.

For a feature, review the request, paths and check in `HEXYBOT_DRAFT_POLICY`,
then comment exactly `@hexybot approve`. The workflow checks the numeric owner
list, current write permission and optional direct CODEOWNERS rules. It binds
the original comment to the issue text and default branch commit. A changed
issue or deleted approval stops publication. Close the issue to decline.
Use a new approval after a change. This workflow uses the split Git token
described above and the draft provider secret. The installed HexyBot copy
uses its existing Command Code secret.

A reproducible bug can proceed automatically when an operator has defined
`HEXYBOT_REPAIR` as JSON with a `signature` (a distinctive error phrase of
at least ten characters), `path` (the policy's sole editable file), `blob`
(the full known-bad Git blob SHA) and `goal` (the approved repair instruction).
Use a trusted verifier outside the editable scope. Only the fixed goal and
approved source reach the model. A matching report cannot change that goal.
Duplicate reports for that revision share a branch. Set
`HEXYBOT_AUTO_BUGS=false` to disable this path. Direct CODEOWNERS enforcement
requires manual approval instead. Unknown bugs and ambiguous reports still
need review. No catalog entry is configured by default. There is no automatic
merge or deployment.

### Reproduce unknown revisions and handle review feedback

An operator can replace the known bad blob in a repair rule with a fixed
`probe` argument array. The trusted probe must exit 42 only for its named
regression. HexyBot requires that result before inference, runs the normal
checks on both trees and requires the probe to pass on the candidate.
Use a trusted verifier outside the edit scope. No commands come from reporters.
For a static application, see [browser issue repairs](goal-qa.md#reproduce-a-reported-browser-bug).

The verified follow-up workflow requires `HEXYBOT_REMEDIATION` with the
installation policy in `policy`, the draft bot's numeric user ID in `author`
and trusted external reviewer bot user IDs in `reviewers`. Supply the PR number,
exact head SHA and scoped owner goal. Only managed, open, same-repository
drafts targeting the default branch qualify. A second draft targets the original
branch. Review and merge that follow-up before its parent. The [manual update option](#update-a-managed-draft) can instead add a commit.

Set `HEXYBOT_AUTO_REVIEW_FIXES=true` to accept a formal change request from
an allowlisted reviewer through the follow-up workflow. Feedback is untrusted.
A changed head, superseded review, pagination, CODEOWNERS requirement or
multiple-owner policy blocks this mode. Leave automatic remediation
off for projects requiring human approval of each change.

### Run the independent draft reviewer

The [independent review workflow](../.github/workflows/independent-review.yml)
can submit up to three deterministic JavaScript or TypeScript findings as
one formal change request. It runs after the configured PR Checks workflow
passes and only reads patches on eligible managed draft heads. Only files
listed in the remediation policy are eligible. No findings, incomplete patch
evidence or an existing review from the same App on that head produce no
new request.

Install a separate GitHub App on the repository with Pull requests write
and Metadata read. Set the repository variables
`HEXYBOT_INDEPENDENT_APP_ID`, `HEXYBOT_INDEPENDENT_INSTALLATION_ID`,
`HEXYBOT_INDEPENDENT_REVIEWER_USER_ID` and
`HEXYBOT_INDEPENDENT_CHECKS_WORKFLOW` to their respective numeric IDs.
Restrict the `hexybot-independent-review` environment to the default
branch and add the App private key there as `HEXYBOT_INDEPENDENT_APP_KEY`.
Add only the reviewer's bot user ID to the follow-up and remediation
reviewer lists. The review workflow uses no model credential. The verified
follow-up workflow checks its own authorization and publishes a separate
draft unless in-place updates are explicitly configured.

### Signed clean-room spec-bot bridge

Use the [issue intake workflow](../examples/issue-intake.yml) for a bot
that publishes signed `[feature]` issues. Enable intake and set
`HEXYBOT_TRUSTED_SPEC_BOTS` in the receiving repository. Supply a JSON array
or its single-line base64 encoding. Replace the sample login, key and fingerprint.

```json
[
  {
    "login": "spec-source[bot]",
    "keyId": "ed25519:0123456789abcdef",
    "publicKeyPem": "-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEA...\n-----END PUBLIC KEY-----\n",
    "questionMention": "@spec-source"
  }
]
```

Use one entry per publisher, up to ten. HexyBot checks the live bot author,
the public key fingerprint, the signed data and its validity window.
Optional `allowedSourceModes` restricts every signed provenance reference to
a listed `sourceKind`. Use a dedicated key per trust boundary. The v1
signature covers the envelope, while the visible title and description
remain editable and untrusted. Review them before approving a draft.

For a publisher implementing this format, see the
[synthetic signing example](../test/spec-fixture.ts). Put the request and
success criteria in the visible issue body, omit HexyBot commands, then
end with one line in the following format.

```text
<!-- signed-spec-v1:BASE64URL -->
```

Encode the signed JSON envelope as unpadded base64url. A publisher may
replace `signed` with its own lowercase namespace. The namespace grants
no permissions. Version 1 uses Ed25519 over canonical JSON. The
`keyId` suffix is the first 16 hex digits of the SHA-256 digest of the
public key's SPKI DER bytes. This footer is a HexyBot interoperability
convention. Ordinary [peer commands](github-assistant.md#allow-other-github-apps)
use GitHub comments and need no signing keys.

Intake classifies the issue. It never starts automatic repair for a bot.
A maintainer or separately permitted bot can then post `@hexybot triage`
with issue triage enabled. To invite an answer, set `questionMention`,
configure [App publication](github-assistant.md#installation-settings) in
`hexybot-triage` and let the publisher accept questions from HexyBot's App.
If triage needs clarification, HexyBot posts a command on the issue.

```text
@spec-source question spec-retry How many retries should be allowed?
```

Without the optional mention or App publication, HexyBot asks the people
on the issue. A peer's answer stays in the discussion. HexyBot does not
execute it, change the spec or resume work automatically. Ask the publisher
for an updated signed issue if the scope changes.

Drafts use the same publisher list unless the draft policy sets its own
`trustedSpecBots` array. An empty array there disables signed drafts.
HexyBot rechecks the signature before using the visible text, keeps the
footer out of model input and binds approval to the full issue body and
publisher ID. Renew expired handoffs before requesting approval. Only
authorized human owners may approve.

## Check repository size before enrollment

After [building the CLI](review.md#build-once), run `node "$HEXYBOT" preflight` from the root of the repository you want to enroll. It checks the
committed HEAD tree against the verifier's metadata rules without contacting
GitHub or a provider. The JSON report contains counts, limits and rejection
categories. Exit code 1 indicates a blocked tree or a failed inspection.
Eligibility covers metadata only. Blob content, targets, permissions, Docker
and baseline checks still run during a draft. Review-only use is independent.

## Cover local Git hooks

GitHub API publication skips local Git hooks. Check the preflight report’s
`hookTooling` list and the draft PR’s verification notes for signals from
Husky, pre-commit, Lefthook, lint-staged, simple-git-hooks, commitlint and
`.githooks`. Detection uses common root configuration filenames and selected
top-level configuration keys in a committed root `package.json` up to 32 KiB.
Sparse drafts may omit package metadata. Custom locations, local Git settings
and nested workspaces can escape detection. A match neither proves a hook
is active nor counts as a passed check. Detection never runs hook commands.

For each hook, identify the rule it enforces. If Husky invokes lint-staged
to format staged files, put the formatter in the pinned verifier image and
run its read-only check mode against the source tree. For example, use
`["prettier", "--check", "src"]` as a
[path-specific check](gateway.md#path-specific-instructions-and-checks)
alongside the main test suite for targets under `src/`. Run checks
that need a Git index, commit message or writable checkout in isolated PR CI
and require them before merge. For a pre-commit suite, prepare pinned tools
and hook environments in CI, run `pre-commit run --all-files` and fail on
rewrites. Keep credentials out of jobs executing repository code.

## Context and revisions

These optional settings have synthetic coverage. Start with a disposable
repository and a trusted verifier. Each setting affects the policy revision.

- Set `contextPaths` to up to eight exact files or directory prefixes ending
  in a slash, such as `["src/math.ts", "test/"]`. This adds read-only
  context without expanding `paths`. Directory search ranks source and test
  files by path and identifier matches at the pinned revision. The model
  receives at most eight context files totaling 64,000 bytes. Individual
  files must fit 32 KiB. Gateway questions inspect up to 64 eligible files
  totaling 1 MiB and stop if the selection is larger. Hidden paths, known
  sensitive files and symlinks are excluded. Inspect the scope for secrets
  before enabling it.
- In single-model approval mode, set `revisions` to 1 or 2 to allow that
  many additional attempts per run. Reserve enough calls for the initial
  patch and revisions. The default is zero. A trusted candidate check
  reporting regression exit 42 triggers a revision. [Gateway reviewers](gateway.md#review-candidates-before-publication) can also request a revision. The model receives
  the rejected patch and original inputs. Reviewers look for reachable failures
  after accounting for guards and requested behavior. Repair instructions ask
  the author to check concerns against the original, preserve correct edits
  and avoid inventing missing diagnostics. If a revision produces any tree
  already rejected by checks or reviewers in this run, HexyBot stops before
  repeating the checks or reviews and publishes nothing. This applies even
  when the edit format changes or another attempt intervenes. A restored
  candidate still needs fresh verification on a new run. Raw logs stay local. Infrastructure
  errors and failed authorization stop the run. The final tree must pass.
- For a gateway proposal or manually dispatched draft in GitHub Actions, allow removal
  by listing an existing file in both `paths` and `deletePaths` in approval
  mode. To rename, grant removal of the old path and creation of the new
  path separately. Do not enable deletion for public issue intake. Check
  the allowed removals in the proposal or dispatch summary before approval.

## Inspect draft outcomes

The gateway dashboard shows the most recent reported attempt under **Job
details**. The **HexyBot verified draft** workflow writes the outcome to its
run summary. Source workers include it in their summary. Reports include a result code, the
number of candidates sent for checks and elapsed milliseconds per phase.
Model request counts and input bytes measure calls made by the draft
workflow. Team engines and provider retries may make additional calls.
Input bytes cannot establish provider token usage or cost. When the Pi
adapter receives usage, the phase also lists uncached input, cache reads,
cache writes and output tokens. The response counts show the coverage of
these totals. For API routes with catalog pricing, the report includes the
estimated subtotal and how many responses it covers. Subscription calls
report tokens without a dollar estimate. Use the estimate for comparisons,
and use the provider's billing records for actual spend.

`repeatedExplorations` counts valid patch proposals returned after the draft
stopped exploring because it saw the same evidence again. The candidate
still needs to pass verification. The counter is separate from
the final result, such as `repeated-candidate` or `model-timeout`.

The **HexyBot verified draft** workflow summary records the HexyBot checkout
revision, run ID and attempt, then appends draft phases as they start.
Before publication it records the verified Git tree. After GitHub confirms
publication, the outcome also reports the draft URL and the exact head
that matched that tree. Use the draft's Checks tab and confirm its current
head matches the recorded head before relying on those results.

The follow-up remediation workflow reports the PR link and whether the
configured check passed. It currently omits the verified tree and head from
its summary, including for managed updates.

If the verified draft run stops during publication, use its run summary to
decide where to start investigating. Check for an existing draft before retrying.
A phase entry records the start of a phase. Publication still requires the
existing authorization and reconciliation checks. A replay checks approval
again after verifying the candidate and before looking up the existing draft.

A model timeout is reported when the failure returned by the draft engine
is a timeout. The overall draft deadline and timeouts elsewhere in the
workflow report `timeout`. A verifier failure outside the build and
regression results reports `verifier-failure`. Reports omit raw errors,
prompts and patches. A process interruption can prevent a report
from being written. Recheck any existing draft before retrying publication.

## Update a managed draft

For manual [remediation](../examples/remediation.yml), set `update` to
`true` alongside `policy` in `HEXYBOT_REMEDIATION` and select the workflow's
update input. Both switches are required. An authorized owner must specify
the exact head, managed draft number and goal. The worker verifies the
candidate before committing regular non-executable file changes through
GitHub's expected-head mutation. It checks the returned tree against the
verified tree. Inspect the branch after a lost response or mismatch before
retrying. Dispatch CI separately if the workflow token suppresses new runs.
Automatic feedback opens a separate follow-up draft by default.

### Bounded automatic updates

To opt into repeated commits on a managed draft, set both `update` to true
and `rounds` to an integer from 1 through 3 in `HEXYBOT_REMEDIATION`.
Grant the App contents write and pull requests read for this mode.
The current PR commit count, including human changes, must be at most
`rounds` before each attempt. A PR starting with one commit can receive
up to that many additional commits while its history stays intact.
Protect the managed namespace against force pushes. This limit counts
commits rather than model calls. Budget separately for failed runs.

- For review feedback, also enable `HEXYBOT_AUTO_REVIEW_FIXES` and list
  trusted reviewer bot IDs. Each round requires a new change request
  against the current head and a passing baseline.
- For CI, set `ciWorkflow` to the numeric ID of the trusted Checks workflow
  and set `repairBaseline` in the draft policy. Match the workflow name in
  the template if yours differs. The worker rechecks the failed PR run,
  attempt, repository, branch and revision. Its offline verifier must
  reproduce the regression with exit 42. A failing Actions run alone
  cannot authorize a patch.

Remove `rounds` to stop new automatic commits. Cancel in-flight jobs if
necessary. Review the final diff, CI results and branch protections before
merging. This mode has synthetic coverage only.

### Explore and repair before publication

Approval policies can set `explore` to 1–4 with `contextPaths`. Before
returning edits the author may list a prefix, search a literal or read a file
from the verified, approved read-only context. Lists and searches return at
most 32 paths. The worker rejects unapproved reads. Exploration cannot change
the edit grants or run commands. A read may request up to 120 lines using
`{"read":{"path":"src/example.ts","start":8,"lines":20}}`. Line numbers
start at 1, and the result includes the source blob SHA and exact text.
The author is asked to use supplied evidence first and request only missing
ranges that could affect the patch.
If a list or search request repeats, or a read returns evidence already
provided, the next model call must propose a patch. Distinct list and search
requests each contribute an observation even when their path lists match.
Budget one extra model call per configured lookup. This option excludes
draft teams.

With `revisions` set to 1 or 2, `buildRepair: true` also permits revisions
after candidate checks exit 1 or 2. Only the exit status and up to eight
recognized exception classes or TS and E error codes with approved paths and line numbers reach
the author. The worker scans at most 32 KiB of output and discards the raw
text. Timeouts, Docker errors and unexpected baseline failures stop the run.
The candidate must still pass every configured check before publication.

### Reuse exploration evidence

A read can return a reference to text already supplied in the same request.
The reference preserves the requested line range and consumes the same
inspection turn. Exact repeated reads still end exploration.

On a revision using the same fixed route, the latest applicable read of up
to 4 KiB can accompany the rejected patch if it adds context. The excerpt
comes from the pinned base and stays within the existing input cap.
Checkpoints can retain a read reference and recover its excerpt from the
approved base when it fits the checkpoint and request limits. Alternate
repair routes receive the original task input and rejected patch.
