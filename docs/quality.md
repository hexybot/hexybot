# Offline review quality

[Documentation](README.md) · [Build the CLI](review.md#build-once) · [Run a sample](../README.md#try-it-offline)

Run these commands in the Git repository you want to scan. The preview shows the patch. Analysis prints a JSON report without calling a provider, writing to the repository or posting comments.

```sh
node "$HEXYBOT" review --staged --dry-run
node "$HEXYBOT" analyze --staged
```

For the [sorting example](../README.md#try-it-offline), check `findings[0].rule` for `numeric-sort` and `findings[0].line` for `1`. The command exits successfully even when it finds a problem. Check `coverage.skipped` before interpreting an empty findings list. The report contains source code, including when no rule matches.

## Read the report

The scanner reuses the review snapshot's path, text, and size exclusions. It
checks added JS and TS lines for simple assignment conditions, lexicographic
sorting of numeric literals, awaited asynchronous `forEach` callbacks, and
identity comparisons against fresh literals. The rules match individual lines.
A syntax-aware or semantic analysis could see cases these checks miss, including
equivalent expressions and regressions spanning multiple lines.

The report includes a fingerprint for the sorted snapshot and each finding. A
finding fingerprint includes its location and changes when the line moves.
Coverage reports skipped files, scanned lines, context omissions, and dropped
diagnostics. Compact context contains exact added lines with paths and line
numbers, omitting surrounding and deleted lines. It caps each JSON chunk at
2 KiB and the chunk array at 8 KiB. The deterministic scanner still checks
snapshot lines omitted from compact context.

Use `node "$HEXYBOT" analyze --staged --pages` to include the remaining
eligible lines in the local report. Read `context` first, then each entry
of `continuations` in order. Each page retains the same limits. The report
can contain more source code in total. Coverage counts all returned pages.
A line too large for a single chunk still counts as omitted. This option
does not change hosted review budgets or send any data to a provider.

## Import contracts

To include a local diagnostics report, pass its filename as the last argument. The scanner also runs its built-in rules. Use the `source` field to distinguish `generic`, `sarif` and `deterministic` findings.

```sh
node "$HEXYBOT" analyze --staged /private/diagnostics.json
```

Generic JSON uses a single `findings` array of up to ten items with exactly
`path`, `line`, `severity`, `title`, `evidence`, and `suggestion`. Use
`high`, `medium`, or `low` for severity. Evidence must quote a nonempty
substring of the changed line at the supplied location.

The staged CLI accepts SARIF 2.1.0 from up to ten runs and 1,000 results
per run within the existing 1 MiB file limit. It retains up to ten changed-line
findings, including scanner and rule identifiers when supplied. Pass reports
from a trusted scanner run against the staged code. The CLI matches relative
paths, absolute paths under the working directory and Semgrep's
`%SRCROOT%` against the staged snapshot. It does not use paths to read files.

The `scanners` field reports tool status and counts off-diff, duplicate and
omitted findings. Reports omit results with no single physical location or
with ranges longer than 100 lines. Missing invocation status stays unknown. An explicitly failed
scanner supplies no findings and makes coverage incomplete. Invalid report
structure still stops the command. The diagnostics context for hosted reviews
continues to accept the strict format with up to ten results, repo-relative
paths without URI bases, and a snapshot digest.

## Optional repository map API

Run `node dist/cli.js map scope.json paths.json` with a scope object containing `repository`, `tree` and `policy`, and a JSON array of approved paths. Save the checksum separately if you cache the output.

`buildRepositoryMap(scope, paths)` takes an approved file inventory from the
trusted tree and returns a key, serialized contents, and SHA-256 checksum.
The scope takes an installation-scoped repository identity, immutable Git tree
ID, and policy SHA-256. The map format version is part of the key. Maps contain
paths only and cap both serialized size and path count.

`restoreRepositoryMap(scope, trustedChecksum, contents)` returns the map
for an exact match or `undefined` for a cache miss. Obtain the expected
checksum from a trusted source independent of the cached payload. Use the
current tree in the restore scope. The API leaves storage and path lookup to
the caller and analysis works without the map.

## Evaluation

Run `node scripts/eval.ts` and `node scripts/bench-context.ts`. Evaluation
uses ten seeded and five clean synthetic patches and reports detections,
unexpected findings, elapsed time, and zero provider cost. The benchmark
reports sanitized full diff and compact array sizes, retained lines, and
separate timings for an optional trusted path map build, restore, and lookup.
The map benchmark checks related test-path lookup on synthetic inventories.
It does not measure symbol graph recall or model token use.

Run `node scripts/bench-batches.ts` to rotate a 30-file fixture through
three orders. A fake reviewer recognizes one exact marker in each third.
The report compares a single call (limit zero) with two and four bounded
calls. It counts delivered lines, distinct markers and duplicates. A partial
result means some batches could not run within the limit. This measures
delivery to the reviewer independently of its ability to diagnose defects.

### Compare review prompts

Run `node scripts/eval-review.ts` with Node 24. The offline control sends 51
synthetic snapshots through the review code with an empty fake reviewer.
Expect 28 missed defects, zero hits and zero provider calls. The cases include
24 clean changes, one missing adapter implementation and 26 buggy changes.
Fixtures include misleading PR discussion, a valid guard, two defects on one
line and defects with different priorities. The scorer tests diagnosis,
independently of the deterministic scanner above.

To evaluate a [local Codex subscription](codex.md), confirm the login with
`node dist/cli.js status codex`. From a trusted local checkout, run
`node scripts/eval-review.ts live baseline codex gpt-6.1-terra` and repeat
with `candidate` on the same model. Redirect each result to a separate
private file. These runs consume subscription quota. CI cannot use the
local login. Live rows include the requested model, provider, variant and
reported input and output tokens for each response. Empty usage means the
provider did not report counts. Keep unpriced usage separate from free runs.

For an optional paid run, set `HEXYBOT_EVAL_KEY` privately for the chosen
provider. Use a private output directory outside the checkout. For example:

```sh
node scripts/eval-review.ts live baseline openai gpt-5-mini > /private/before.json
node scripts/eval-review.ts live candidate openai gpt-5-mini > /private/after.json
node scripts/eval-review.ts live verified openai gpt-5-mini > /private/verified.json
node scripts/eval-review.ts score /private/after.json
```

Run the score command only after grading. Use `baseline` for the original instructions,
`evidence` for the evidence rubric alone and `candidate` for the combined
review. Substitute `behavior`, `compatibility`, `runtime`, `access`, `efficiency`
or `correctness` to isolate a specialty with the rubric and final sweep.
Each variant uses 51 calls. Verified adds up to 51
more calls to the candidate run and retains original candidates for auditing.
A failed request stops the trial. No labels go to the provider.

Grade each visible finding in order. Replace each null grade with the
zero-based index of the cause it explains. Use -2 for the named distractor
and -1 for other unsupported reports. In ordered cases, cause indices list
findings from highest to lowest priority.
Check trigger and effect, since matching a line alone is insufficient.
Adjudicate novel valid issues before scoring and correct the fixture if needed.
Fill each row’s `costMicros` with the total measured cost in millionths of
one currency unit. Leave unknown costs as `null` to score accuracy without
a cost estimate. The comparison never recommends a change when either
trial has unknown costs. Score each file separately. Repeated diagnoses count once.
The missing-context case counts separately from clean noise. Compare misses,
false positives, distractor hits, ranking errors, duplicates, total latency
and cost per hit. Audit high-impact
rejects in the verified output. Repeat on the same model and hold out whole
case families before tuning. These synthetic trials cannot establish production
accuracy.

## Gortex caller maps

An existing indexing job can publish one portable caller map per query.
Use a push to the default branch, a scheduled job, an operator command or
an external build system. Readers do not need Gortex installed, a running
daemon or a copy of the old commit. HexyBot never starts a refresh. Keep
ordinary reviews independent of the index.

### Publish from a trusted checkout

Run after your existing indexer has finished for the checked-out commit.
Keep the raw export private. Confirm that the index actually belongs to
this checkout and revision before exporting. The CLI checks paths, symbol
ranges and call-site names against Git blobs. These checks can detect a
stale export but cannot prove that every edge was indexed.

This example uses a tracked repository with Gortex prefix `repo`. Adjust
the approved paths and repository identity for your installation. The
policy digest should cover the index configuration, exclusions and access
policy. Set the parser digest to the engine digest for embedded parsers
or to a digest covering your external parser set. Use the same platform
identifier on readers as on the publisher.

The example assumes a clean, isolated index built for this exact tree.
For a long-running external daemon, also use `--require-fresh` on the
query and verify the indexed revision through the producer. If freshness
is unknown, keep the previous published map and manifest. Gortex v0.64.14
returned exit 4 with unknown relation freshness on a two-file fixture
even after tracking settled. Never relabel an old export with a new tree.

```sh
set -eu
out=$(mktemp -d)
gortex query callers minimum --format json > "$out/raw.json"
jq -n --arg tree "$(git rev-parse 'HEAD^{tree}')" \
  --arg engine "$ENGINE_SHA256" --arg parser "$PARSER_SHA256" \
  --arg policy "$POLICY_SHA256" \
  '{repository:"installation-42/repo-123",prefix:"repo",platform:"linux-x64",
    paths:["lib.ts","lib.test.ts"],tree:$tree,engine:$engine,
    parser:$parser,policy:$policy}' > "$out/scope.json"
node "$HEXYBOT" graph "$out/scope.json" "$out/raw.json" > "$out/map.json"
jq '{tree,checksum}' "$out/map.json" > "$out/manifest.json"
```

Publish the map first, then atomically replace the manifest. Readers can
use a stable path for each. Keep the scope under operator control. Its
tree field can stay at the initial value when using a manifest. Update
scope when changing the approved inventory, policy, platform or engine.
The manifest must come from a separate trusted channel. Examples include
a protected configuration checkout, a verified signed payload or an
authenticated read from a trusted job. Never use the checksum from an
untrusted cache entry to authenticate that same entry.

For GitHub Actions, an existing producer can save the portable file with
an exact key derived from its trusted checksum. The consumer can restore
that key without prefix matching after loading the protected manifest.
Allow only metadata safe for readers of the repository cache. Keep private
maps in access-controlled storage. Never cache a daemon store or agent home.

### Query from another checkout

Run at the repository root with a clean set of approved files. Pass an
independent checksum instead of `@manifest.json` to pin one export and the
matching tree in the scope. Use a dedicated map for each target symbol.

```sh
node "$HEXYBOT" callers scope.json map.json @manifest.json minimum
```

- `exact` means the indexed and current trees match. Results cover the
  supplied export only.
- `partial` keeps edges whose caller and target have identical Git blob IDs.
  Changed approved files and callers of changed targets get text lookup.
  Treat retained edges as hints. Other changes can affect resolution.
- `search` means the map or manifest was absent, corrupt or incompatible.
  HexyBot searches approved tracked files at HEAD for the requested text.
- `unavailable` covers dirty approved paths, invalid scope or failed Git
  inspection. Continue the normal diff review without graph context.

Only `matches` come from indexed edges. The first 100 text `candidates`
are paths and line numbers, including possible definitions or comments.
A negative lookup never proves the absence of callers. New or renamed
paths outside the inventory require a refreshed scope. The current importer
accepts complete Gortex AST-resolved call exports with simple identifiers,
up to 2,000 nodes, 4,000 edges and 8 MiB of Git object output. It rejects
unresolved calls, unsupported aliases and truncated queries. Use the opt-in review settings below to include caller metadata.

### Automatic caller selection

Enable this only for metadata approved for all selected model providers.
Without configuration reviews use the diff alone. When enabled, HexyBot
looks for edits overlapping indexed symbol ranges on the old side of the
patch. It can add up to eight hints within 2 KiB and the review byte budget.
Each hint identifies the changed symbol and its file plus a caller name,
relative path and call-site line. No caller source, raw graph or absolute
path is included. Hints describe the previous revision. A finding still
requires an added line in the reviewed diff.

For a staged review, create a trusted profile outside the checkout.
Use absolute paths. The manifest can be refreshed by an independent job.
Alternatively use a fixed `checksum` instead of `manifest` with the matching
tree in the scope.

```sh
jq -n --slurpfile scope "$out/scope.json" --arg root "$(pwd -P)" \
  --arg map "$out/map.json" --arg manifest "/trusted/manifest.json" \
  '{root:$root, map:$map, manifest:$manifest, scope:$scope[0]}' > "$out/profile.json"
node "$HEXYBOT" review --staged --dry-run --graph "$out/profile.json" --json
```

Use the same `--graph` option with a provider or ACP profile. The CLI
compares the map with HEAD. It ignores unstaged edits and omits callers
changed in the index. The dry run shows selected hints in `snapshot.callers`.

For GitHub, have the trusted publisher prepare a repository-specific
Actions variable named `HEXYBOT_REVIEW_GRAPH`. For a small map, generate
the variable value at publication time from the original trusted outputs.

```sh
jq -cn --slurpfile scope "$out/scope.json" --slurpfile map "$out/map.json" \
  --arg repo "$GITHUB_REPOSITORY" --argjson repositoryId "$GITHUB_REPOSITORY_ID" \
  '{repo:$repo, repositoryId:$repositoryId, scope:$scope[0],
    checksum:$map[0].checksum, map:$map[0]}' > "$out/review-variable.json"
```

For larger maps, replace the `map` field with `blob` set to the immutable
Git blob SHA of the map JSON in the same repository. Only store metadata
suitable for that repository's readers. Keep the trusted checksum and scope
in the variable. Update the variable only after a successful refresh.

The prepare job checks the repository name and numeric ID and uses the PR
merge base. When the indexed tree differs, both the caller and target blobs
must still match. Changed callers, renamed targets and unresolved revisions
drop out. An unavailable map, truncated tree, failed GitHub read or oversized
context falls back to ordinary diff review. The workflow sends selected
hints to solo, council and team reviews without another inference request.
Remove the variable to disable the integration.

## Repository learning

A maintainer can compile reviewed outcomes offline. Keep the input private and
outside the checkout. Each array element has exactly six fields.

```json
[
  {
    "ownerId": 12,
    "repoId": 42,
    "pr": 7,
    "at": 1795996800000,
    "topic": "retries",
    "outcome": "confirmed"
  }
]
```

Use numeric GitHub IDs and UTC epoch milliseconds. Choose retries, isolation, compatibility, concurrency, tests, migration, contracts,
dependencies, incidents, documentation, lifecycle, performance, validation or release.
Record confirmed, missed (a confirmed omission) or dismissed once per
topic per PR. Use explicit human judgments. Omit synthetic work, bot replies,
silence and ambiguous outcomes. The compiler cannot establish provenance.

Run `node dist/cli.js learn 12 42 /private/feedback.json`. Inspect the result
and set it as the repository Actions variable `HEXYBOT_REVIEW_LEARNING` with
a workflow pinned to a build containing this feature. Clear it to disable.
The compiler accepts up to 5,000 rows within the 1 MiB input limit. A majority
of at least three distinct recent PRs produces a fixed reminder. The reminder
expires when the oldest contributing observation reaches 90 days. Recompile
after corrections or expiry. Remove obsolete private inputs separately.

Review models in GitHub Actions receive only predefined guidance. Dismissals prompt
extra verification. No finding is automatically hidden. Owner or repository
mismatches stop inference. No comments are harvested and no shared memory
service is required.

### Repository intelligence

Run `node dist/cli.js intelligence /private/scope.json` from the root of a
trusted local checkout. Use the full commit from `git rev-parse HEAD` in
place of the example. Supply up to 256 unique regular files present at that
commit, including up to 16 non-test targets.

```json
{
  "head": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  "paths": ["src/automation/dashboard.ts", "test/automation.test.ts", "docs/handoff.md"],
  "targets": ["src/automation/dashboard.ts"]
}
```

The command examines file names in up to 200 first-parent commits. It reports
frequently changed files and up to three related tests and companion files.
Name overlap ranks first. Ties use the strongest pair's shared edit count
divided by the geometric mean of their edit counts, then edit frequency.
Test and spec naming is heuristic. Review suggestions before adding approved
paths or [verification checks](gateway.md#path-specific-instructions-and-checks).
No file content goes to a model. The report stays local and grants no access.

Replay predicts each commit's tests using earlier changes within this scope.
A trial requires a changed non-test file and a changed test observed earlier.
A hit means one of three predictions matched a changed test. Both arms fill
empty slots by popularity, while the final suggestions omit unsupported paths.
Shallow history and the current file list limit coverage. A hit cannot show
that a test detected a defect. Keep required checks enabled.

### Compare strategies

Run `node dist/cli.js compare-strategies OWNER_ID REPO_ID /private/trial.json`.
Choose a kind from model, specialist, context, prompt, repair, tool,
escalation, skill or adapter. Grade both variants on the same held-out tasks
with fixed revisions and independent checks. Use distinct numeric task IDs,
current epoch milliseconds and complete measured costs in the same currency.

```json
{
  "kind": "context",
  "rows": [
    {
      "ownerId": 12,
      "repoId": 42,
      "task": 1,
      "at": 1795996800000,
      "baseline": {
        "verified": true,
        "confirmed": 1,
        "missed": 0,
        "falsePositives": 0,
        "interventions": 1,
        "costMicros": 50,
        "elapsedMs": 200
      },
      "candidate": {
        "verified": true,
        "confirmed": 1,
        "missed": 0,
        "falsePositives": 0,
        "interventions": 0,
        "costMicros": 50,
        "elapsedMs": 200
      }
    }
  ]
}
```

At least five pairs from the past 90 days are needed for a recommendation.
No task can lose verification or confirmed findings, or increase misses,
false positives or interventions. Total cost and elapsed time cannot rise.
Quality, interventions or cost must improve. This is a screening rule.
Review individual cases and sample uncertainty before changing settings.
The command checks supplied counts and scope. It cannot verify their origin,
change policy, call providers or train a model.

### Compare graded prompt variants

Run `node scripts/eval-review.ts compare /private/before.json /private/after.json`
on two fully graded trials from the same model and fixture revision. A
recommendation requires retaining every previously detected cause without
increasing duplicates, false positives, clean-case noise, unsupported claims,
total latency or cost. At least one measure besides latency must improve.
Repeat trials to account for timing variation. The comparison is advisory
and cannot change prompts, routing or publication settings.

### Repeat the harness benchmarks

Run `node scripts/bench-harness.ts 3` on each revision with the same Node
version and frozen dependencies. The JSON contains context bytes and
coverage, simulated routing and calls, scanner controls, and an empty
reviewer control with input size for both the baseline and evidence prompts.
Project CI runs one repetition. Each local repetition runs the same fixtures in fresh
processes without provider calls. Save output outside the repository.
Compare timings across multiple runs on the same machine.

For model quality, use the paired review variants in
`scripts/eval-review.ts` with a pinned approved model and independently
graded reports. Compare verified outcomes and known false positives before
changing prompts, context selection or routing. The offline harness
benchmark does not measure live inference quality or cost.
