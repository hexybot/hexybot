# Verify a release and trace its requirements

Run this offline check when you have the release bytes, build provenance and a software bill of materials (SBOM). You can also require signed test results for specific project requirements. HexyBot checks one artifact per report. It reads Git objects directly, never runs project code and makes no provider calls.

## Choose the release scope

Start with the [repository example](../examples/release-evidence.json). Merge the `compliance` settings into `.hexybot/config.json` through protected review. The release command applies the policy from the **base commit** to both trees. A change to the candidate's config takes effect after a trusted base update.

- Set `release.artifact` to the exact file name in the signed statements. Set `release.sbom` to `SPDX` or `CycloneDX` to require one format. Omitting that field accepts either supported format.
- The `frameworks` list selects review guidance. Each requirement names a selected framework and a control reference chosen by your team. Have a domain owner review the mapping. The optional `release` section activates the deterministic evidence checks.
- Omit `requirements` for provenance and inventory checks alone. For traceability, give each requirement a case-sensitive `project/ID`, one requirements document, one implementation file and a separate test file. You can also specify a separate design decision. Use exact, eligible paths under the same [scan policy](compliance.md#keep-an-evidence-history). The config limit is 32 KiB and the list limit is 100 requirements.

For example, put `[api/REQ-1] Reject anonymous access.` in `req.md` and `[api/REQ-1] Check identity before reading records.` in `decision.md`. Add a comment with `[api/REQ-1]` beside the implementation and test. Have the trusted test runner report `api/REQ-1` in its passing tests. A passing `admin/REQ-1` or `api/REQ-10` gives no credit here.

A document needs text beside the marker. Lines longer than 4,096 UTF-16 code units cannot supply a marker or count as implementation or test code. In implementation and test files the marker must be in a comment and the file needs separate code. Use the language's usual comment form, such as `//`, `#`, SQL `--`, markup comments or multiline `/* ... */`. Quoted examples do not count. JSON cannot serve as a code link because it has no comment syntax.

In SQL, place markers outside [PostgreSQL dollar-quoted strings](https://www.postgresql.org/docs/current/sql-syntax-lexical.html#SQL-SYNTAX-DOLLAR-QUOTING), including function bodies delimited by `$$` or `$tag$`. A comment above the function definition can link it to the requirement.

HexyBot treats a standalone TODO, TBD, FIXME, placeholder or pending label as unfinished. A complete requirement such as `[api/REQ-1] Deny access while approval is pending.` counts. These are text heuristics and can miss language-specific syntax. Markers identify links for a reviewer. A human still needs to check whether the implementation satisfies the requirement and whether the test exercises it.

## Pin verification policy outside the repository

Use a private operator-controlled directory per tenant. Keep the CLI, trust file and journal outside the checkout and evidence directory. Use a trusted checkout with both commits available and check that it belongs to the configured source and repository IDs. Never let a pull request select these inputs, the build parameters or the signing keys.

Create `trust.json` with the following shape. Substitute your source URI, builder, build type, exact external parameters and PEM-encoded Ed25519 **public** keys. Each key belongs to the service authorized to make that claim. Omit the tests key if there are no required tests. Keep all signing operations with the trusted producers.

```json
{
  "source": "git+https://example.invalid/team/api",
  "builder": "https://example.invalid/runner",
  "buildType": "https://example.invalid/build/v1",
  "externalParameters": {
    "source": "git+https://example.invalid/team/api",
    "target": "production"
  },
  "keys": {
    "provenance": "<builder public key PEM>",
    "sbom": "<inventory service public key PEM>",
    "tests": "<test runner public key PEM>"
  }
}
```

The source must be the same in both places. Use HTTPS or Git over HTTPS identifiers without credentials, queries or fragments. HexyBot compares them as strings and never fetches them. The operator selects trusted signers and handles rotation and revocation. The trust file limit is 64 KiB.

## Collect the evidence

Stage immutable regular files in a separate private directory outside the checkout. Use the fixed names below. HexyBot rejects symlinks and hard-linked files. The signed files must each contain a single [DSSE envelope](https://github.com/secure-systems-lab/dsse/blob/master/protocol.md) up to 8 MiB with media type `application/vnd.in-toto+json`, one Ed25519 signature and an [in-toto Statement v1](https://github.com/in-toto/attestation/blob/main/spec/v1/statement.md) payload. Each statement needs exactly one subject of the form `{"name":"api.tar","digest":{"sha256":"<lowercase hex>"}}`.

1. **`artifact`** holds the actual release bytes, up to 4 GiB. Copy the artifact under this fixed name without changing the bytes. The signed name stays `api.tar` in this example.
2. **`provenance.json`** uses [SLSA build provenance v1](https://slsa.dev/spec/v1.2/build-provenance). HexyBot checks the builder ID, build type and entire external parameters object. Include exactly one matching source URI in `buildDefinition.resolvedDependencies` with `digest.gitCommit` equal to the full head commit.
3. **`sbom.json`** uses an [SPDX 2.3](https://github.com/in-toto/attestation/blob/main/spec/predicates/spdx2.md) or [CycloneDX](https://github.com/in-toto/attestation/blob/main/spec/predicates/cyclonedx.md) predicate. For SPDX, include the document identity, creation information and a package inventory with unique IDs. Identify one primary package through `documentDescribes` or a document relationship. Its SHA256 checksum must match the bytes. For [CycloneDX 1.6](https://cyclonedx.org/docs/1.6/json/), include a nonempty top-level component inventory and a matching SHA-256 in `metadata.component.hashes`.
4. **`tests.json`** is required when the policy names requirements. Use the [in-toto test result v0.1](https://github.com/in-toto/attestation/blob/main/spec/predicates/test-result.md) predicate. Include the same source URI and Git commit descriptor in `configuration`. Require `result` of `PASSED`, no failed or warned tests and exact requirement IDs in `passedTests`.

Use the [synthetic fixture](../test/release-evidence.test.ts) to see complete statements and exercise both formats with ephemeral keys. After the [frozen install](../CONTRIBUTING.md#set-up-once), run `node --test test/release-evidence.test.ts` from the HexyBot checkout. The checks cover this narrow evidence profile. They cannot establish full schema validity, inventory completeness, build isolation, a SLSA level or certification.

## Run and interpret the checks

Use a trusted [CLI build](review.md#build-once) from the project root. Set the two SHA variables to full commit IDs. The optional last two report arguments select a private SQLite journal and numeric owner/repository IDs. The gate accepts no journal and prints counts and decisions only.

```sh
umask 077
report=$(mktemp /private/hexybot/report.XXXXXXXX) || exit 1
hexybot compliance release "$BASE_SHA" "$HEAD_SHA" \
  /private/hexybot/trust.json /private/hexybot/bundle \
  /private/hexybot/history.sqlite 12/34 > "$report"
hexybot compliance release-gate "$BASE_SHA" "$HEAD_SHA" \
  /private/hexybot/trust.json /private/hexybot/bundle
```

Keep each report private. It contains paths, control mappings, source and builder identifiers, digests and exception metadata. Look under `releaseEvidence` for the artifact hash, verification time, signing key fingerprints (SHA-256 of public key SPKI), statement and envelope hashes, inventory count and per-requirement links. Each link shows the head Git blob, marker line and whether the file changed. Use `fix` on a gap to guide the next check.

- A stale commit calls for evidence from the current build. A digest mismatch calls for checking which bytes the producer used. An untrusted signature calls for checking the producer and pinned key independently.
- A broken link needs a review of the named file, marker and scan omissions. A missing test needs a signed passing result for that exact project and requirement. A clean suite summary alone earns no credit.
- The optional journal appends a verified summary for each accepted check. A held or incomplete check leaves earlier summaries intact. The previous result for this repository, source and artifact is marked stale and never contributes to current coverage. Save the full JSON separately for each run.

Run `hexybot compliance release-history /private/hexybot/history.sqlite 12/34` to read the latest 100 accepted summaries for that repository, newest first. Match `scope` to `releaseEvidence.checkpoint.scope` in the private report. Older entries remain in SQLite until you rotate or retire the journal. Each summary contains the commit, verification time and digests. It omits raw evidence and signing keys.

The CLI checks the journal location and repository ID before scanning. If the journal fails during recording, the command still emits the private report, marks `checkpoint.status` as `failed`, sets `hold` and exits 1. Fix the journal and rerun the check. A verification with an equal or earlier timestamp cannot displace the latest checkpoint. If the command reports `conflict` and exits 3, check the runner clock and retry.

An unreadable or invalid trust policy sets `releaseEvidence.trust.status` to `invalid`, skips recording and exits 1. The detailed report suggests what to check without displaying key material.

Use `release-gate` for enforcement. It returns 0 when accepted, 1 for invalid inputs or absent release policy, 2 for blocking fixed findings under `review.mode` of `gate`, and 3 for incomplete scans or release evidence. The private `release` report retains its advisory exit behavior for fixed findings and returns 3 for incomplete evidence. Check `hold` before relying on the report. Release checks also require full evidence in advisory mode. The ordinary [PR gate](compliance.md#release-evidence-and-gates) stays independent.

Publish only the bytes whose SHA-256 matches the verified report. The verifier rechecks file identity and timestamps after checking the statements. Keep staging immutable and check the digest at publication as files can still change after verification. Publication and approval remain separate operator decisions. To roll back, remove the required release job first, then remove the optional release settings and any new framework IDs through protected review. Retain or delete the private reports and journal under your own retention policy.
