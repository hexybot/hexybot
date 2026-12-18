# Offline review quality

Run `node dist/cli.js analyze --staged` to scan staged changes or append a local
diagnostics JSON filename to import findings. Analysis is advisory and runs
without a provider, network requests, repository writes, or automated comments.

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

## Import contracts

Generic JSON uses a single `findings` array of up to ten items with exactly
`path`, `line`, `severity`, `title`, `evidence`, and `suggestion`. Use
`high`, `medium`, or `low` for severity. Evidence must quote a nonempty
substring of the changed line at the supplied location.

SARIF 2.1.0 accepts up to ten total results across up to ten runs. Each result
needs one physical location with a repository-relative URI and a line region.
Every line in the specified range must be added in the snapshot. Use a plain
`message.text` and one of the SARIF levels `error`, `warning`, `note`,
or `none`. HexyBot takes evidence from the staged line. Indexed locations and
URI bases are unsupported. Invalid or ungrounded imports fail the invocation.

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
