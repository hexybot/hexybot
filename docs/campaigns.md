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

### Check intermediate versions

For two or more repositories, add an optional `staged` object to
`integration` in the approved plan. For example, use
`"staged": {"forward": ["test-upgrade"], "rollback": ["test-downgrade"]}`.
Both commands must exist in the pinned integration image.

For a server followed by a client, the worker tests the changed server
with the original client, runs the regular combined check on both changes,
then tests rollback with the original client followed by both originals.
Every step starts in a clean directory with the same selected files as
each member's draft. The worker runs these checks again before publication.
A failed step blocks all publication. Budget for twice as many integration
runs as repositories. These checks exercise source compatibility. They
cannot demonstrate that deployed data will survive a migration or perform
a production rollback.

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

### Cross-browser verification

Keep the Chromium check on every PR. For UI changes, route a second
[verification job](sources.md#route-verification-to-different-machines)
by paths such as `web/**` and shared styles. Give the job a trusted config
like this one. Mount the candidate at `/workspace` and the approved baselines
read-only outside it. Disable network access at the runner boundary for all
engines. Use a disposable verifier with networking disabled, for example
Docker with `--network=none`. Only after enforcing that boundary, set
`HEXYBOT_BROWSER_ISOLATED=1` in the trusted verifier environment for Firefox and WebKit.
Without this confirmation the runner rejects the matrix before launching
any browser. The setting cannot verify or disable networking itself.
Firefox offline mode also blocks intercepted fixture navigation. WebKit
uses offline contexts and Chromium retains its DNS restrictions. Keep
the runner boundary in place for all three.

```json
{
  "browsers": ["chromium", "firefox", "webkit"],
  "cases": [
    {
      "root": "public",
      "steps": [{ "click": "#save" }, { "expect": "Saved" }],
      "golden": {
        "chromium": "/opt/baselines/chromium/saved.png",
        "firefox": "/opt/baselines/firefox/saved.png",
        "webkit": "/opt/baselines/webkit/saved.png"
      }
    }
  ]
}
```

Omit `golden` for functional checks alone. Each selected engine needs its
own reference file for comparisons. A single engine also accepts a path
string. Pin the Playwright version, OS and fonts used to generate each
baseline. A list may contain each supported engine once. Missing browsers
fail the check. Omitting `browsers` preserves Chromium and its report format.
Goal QA and design review keep their existing Chromium captures.

Run `node runner/browser.mjs /opt/checks/ui.json` in the verifier. Cases run
sequentially in fresh browsers. Matrix reports include `browser` and
zero-based `caseIndex`. All results must pass. A harness failure such as a
missing executable or a step timeout takes priority over a regression and
exits 2. Budget for up to three browser launches per case.

To test the runner from a public checkout on a disposable Linux host, use
the pinned design dependencies and the synthetic Firefox overflow fixture.

```sh
npm ci --prefix runner/design --ignore-scripts
runner/design/node_modules/.bin/playwright install --with-deps chromium firefox webkit
export HEXYBOT_PLAYWRIGHT="$PWD/runner/design/node_modules/playwright"
HEXYBOT_BROWSER_MATRIX=1 node --test test/browser-matrix.test.ts
```

For the same smoke test in the enrolled [checkout pilot](goal-qa.md), set
the repository variable `HEXYBOT_BROWSER_MATRIX` to `true`. This adds engine
installation and fixture tests to the pilot and raises its timeout from
ten to fifteen minutes. Application checks still need
their own scenarios and job. Remove the variable and omit `browsers` to roll
back to Chromium.

### Hosted release checks

WebKit coverage does not certify Safari on Apple hardware. For a release,
use a separate trusted job and a revision-specific staging deployment.
The [farm runner](../runner/mobile/farm.ts) accepts
`node runner/mobile/farm.ts sauce web`. It selects only the `hexybot` suite
in `.sauce/web.yml` with retries disabled. Use a pinned saucectl and a
reviewed [Sauce Labs TestCafe suite](https://docs.saucelabs.com/web-apps/automated-testing/testcafe/)
for supported Safari or Edge targets. Follow the [farm credential and
rerun rules](simulator-qa.md#connect-to-verification). Upload only trusted
test files from a clean staging directory. Keep candidate code and secrets
out of the uploaded suite. Hosted runs can incur charges and retain media.
This profile has fake CLI coverage only.

For real mobile browsers, an existing [BrowserStack Automate](https://www.browserstack.com/docs/automate/selenium/sdk-config-generator)
job can use the same workflow and job matching with `evidence` enabled.
Configure device and OS selection in that job. No BrowserStack credentials
are needed by HexyBot. For optional private diagnostics, use a
[read-only MCP grant](knowledge.md#connect-an-mcp-tool) with a compatible
operator endpoint scoped to the approved session. Keep provider logs and
screenshots private. Only the matched Actions job can satisfy verification.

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
