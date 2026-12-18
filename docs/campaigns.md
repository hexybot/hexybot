# Verified changes across repositories

The experimental campaign worker stages one draft per repository and runs
a combined test before releasing any of them. Use a single member for a
scanner repair, dependency upgrade or browser-tested change. The
[example plan](../examples/campaign.json) uses synthetic IDs and image
digests. Offline tests exercise two repositories, including 45 edits in one
member, and simulate GitHub responses. Live releases remain unverified.

## Authorization and recovery

Keep the worker, plan, approval file, credentials and image configurations
outside candidate checkouts. Use one private directory per installation
and campaign, with mode 0700. Set `HEXYBOT_CAMPAIGN_DIR` to its absolute
path. Give the directory only to the trusted operator. Whoever can change
the plan and approval can authorize repository operations and model calls.

1. Save the reviewed plan as `plan.json`. Replace every example ID, commit,
   actor, image, check and goal. The numeric owner and visibility must
   match all repositories. Visibility defaults to private. Public campaigns
   require explicit `"visibility": "public"`. The named human must have
   current write access to every repository. Use only repositories approved
   for shared processing. The combined checker sees all selected files.
2. Run `node scripts/campaign.ts preview` for offline validation. Review the
   plan before placing the printed `verify` value in the file `approval`.
   Set `HEXYBOT_CHECKPOINT_KEY` to an independent 32-byte random key encoded
   as 64 lowercase hex digits. Keep the key separate from the directory.
3. For each repository set credentials with prefix
   `HEXYBOT_CAMPAIGN_<installation>_<repoId>_`. Use suffix `READ` for a
   repository-scoped GitHub token with access to repository metadata,
   contents and collaborator permissions. Set `PROVIDER`, `MODEL` and
   `KEY` for the authorized model route. Provider defaults to OpenAI.
   Preload the digest-pinned verifier images and their dependencies.
4. `node scripts/campaign.ts run` now reads GitHub and can incur provider
   charges. This phase makes no GitHub writes. Review the resulting tree
   IDs before authorizing release. Delete the approval to stop further
   authorized operations. Already started operations can finish.
5. To publish draft PRs, replace the approval with the exact printed
   `release` value. Supply repository-specific `WRITE` tokens with contents
   and pull request write access plus the necessary reads. Run the same
   worker again. Release uses encrypted cached answers, reruns checks and
   requires the approved ordered tree IDs. No provider key is needed for
   release. A missing or modified cache entry stops the job.

The operator supplies the installation ID as a credential namespace.
The worker checks repository IDs, owner, visibility, actor permission and
base commits through GitHub. It does not create installations. GitHub
writes are sequential and can trigger workflows. A late failure can leave
earlier draft PRs open. Keep the same plan and encrypted state to resume.
A changed base requires a new plan. No automatic merge or rollback occurs.
Delete the private state when the task ends. Failed or invalid answers can
be cached. Start a new reviewed verification with fresh state to replace them.

## Scope and verification

Order members by dependency. Explicit `imports` can read named text files
from earlier verified candidates. No implicit repository search occurs.
The combined checker sees directories named by numeric repository ID
under `/workspace`. Its exit status must be zero. Source, imported files
and model answers remain untrusted. The model cannot add repositories,
select executables, change approval or publish.

Each member has one or more disjoint edit `groups` of up to 20 files.
Each group must make a change. Use `context` to include related read-only
files. Later groups can see earlier edits through this context. Explicit
`create` and `remove` lists follow [draft path rules](drafts.md).
Use `build` to select existing paths for large trees. Include all needed
source, context, locks and tests. Sparse builds exclude unselected files
from the sandbox. Each member supports 2,048 selected files and 32 MiB
of materialized content. Individual model targets are limited to 32 KiB,
with a 96 KiB input budget per group. There is no fixed repository count.
Size the worker for all staged trees. A run has a one-hour deadline.
`maxCalls` must cover every group and configured retry, up to two retries
per member. Keep operator policy and verifier commands inside trusted images.

### Browser and screenshot checks

Install [the browser runner](../runner/browser.mjs) with Node 24, Playwright,
its matching Chromium and optional Tesseract in the verifier image.
Use it in a campaign or a [gateway check](gateway.md#path-specific-instructions-and-checks).
Pass a trusted JSON file as the first argument.

```json
{
  "cases": [
    {
      "root": "public",
      "entry": "index.html",
      "width": 1280,
      "height": 800,
      "explore": 12,
      "steps": [{ "fill": "#name", "value": "Demo" }, { "click": "#save" }, { "expect": "Saved" }],
      "ocr": { "required": ["Saved"], "forbidden": ["Error"] },
      "golden": "/opt/baselines/saved.png",
      "maxPixels": 120
    }
  ]
}
```

The runner serves static files through intercepted requests. It explores
up to 32 controls across five interaction levels with fresh contexts,
checks page exceptions and horizontal overflow, then runs the specified
steps. Use `visible` for a selector assertion. OCR reads rendered pixels,
including canvas content. Optional reference PNG comparison reports changed
pixel count and bounding rectangle with an eight-level channel tolerance.
The report omits screenshots and recognized text. Pin fonts, viewport and
test data. OCR can misread text. These checks do not judge subjective
design quality or access live backends. A trusted browser probe may set
top-level `regression` to true to signal a detected regression with exit 42.

### Scanner-backed repairs

For `kind` set to `security`, use a private repository and a mandatory
`probe`. The existing issue must reproduce with exit 42 on the pinned
base. The generated change must pass ordinary checks and the same probe
with exit zero. The [SARIF adapter](../runner/scan.mjs) accepts a trusted
scanner that writes SARIF 2.1.0 to stdout and exits zero on a successful
scan, including when it finds an issue. Configure it in the image.

```json
{
  "tool": "ExampleScanner",
  "rule": "invalid-input",
  "paths": ["src/parser.ts"],
  "command": ["/opt/bin/scan", "--sarif", "/workspace"]
}
```

Scope the scanner to the target rule. Other findings block the attempt.
Failed scans cannot establish reproduction. The operator supplies repair
goals and source scope. No raw scanner log goes to the model. Review the
patch independently and rerun the repository's full security checks.

### Dependency resolution

Install [the resolver](../runner/resolve.mjs) in an image with offline
package caches and the reviewed package manager. Its separate JSON
configuration names a command and the same lock paths as the plan.

```json
{
  "command": [
    "npm",
    "install",
    "--offline",
    "--package-lock-only",
    "--ignore-scripts",
    "--no-audit"
  ],
  "locks": ["package-lock.json"]
}
```

The model edits manifests and compatibility code. The resolver works in a
temporary copy with no network. Only declared existing text locks can return
to the draft. The worker checks their paths, file type, size and content.
The resolver supports multiple lock paths and package manager commands.
Offline npm workspaces have a real fixture. Other managers require compatible
images and separate qualification. Include a frozen install or equivalent
consistency check in the verifier, with scripts and plugins disabled.
Limit each lock to 2 MiB and total encoded solver output to 8 MiB.
