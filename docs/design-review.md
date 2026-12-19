# Design review and browser evidence

The [experimental workflow](../examples/design-review.yml) compares the base
and head of one open, same-repository pull request. A trusted scenario on
the default branch picks the fixture, viewport and interactions. The runner
serves static files, captures both revisions in Chromium, creates a PNG
highlighting changed pixels and records overflow, browser errors and
automated axe rule IDs. The PR summary links to the images and JSON report in
one GitHub Actions artifact. It updates on reruns. An optional existing issue
receives a backlink and the same evidence.

## Run the private pilot

1. Use a disposable private GitHub repository with synthetic fixture data.
   Include the HexyBot source on its default branch so the example can use
   the standalone browser runner and GitHub publisher.
2. Copy [the workflow](../examples/design-review.yml) to
   `.github/workflows/design-review.yml` and
   [the scenario](../examples/design-review.json) to
   `.github/hexybot-design.json`. Set the repository variable
   `HEXYBOT_DESIGN_REVIEW` to `true`. Add the exact numeric owner and
   repository ID pair to the [enrollment list](review.md#repository-enrollment).
   The default fixture is
   `public/index.html` at 375 × 800. Keep fixture roots limited to static
   synthetic assets. Use trusted contributors and a disposable hosted
   runner. The fixture runs browser JavaScript.
3. Commit the baseline fixture to the default branch. Open a same-repository
   PR that adds a 600 px-wide control. Dispatch the workflow on the default
   branch with the PR number and its exact head SHA. Optionally supply the
   number of an existing open issue in the same repository.
4. Open the summary and confirm that overflow changes from No to Yes.
   Download the artifact and inspect `before.png`, `after.png`,
   `diff.png` and `report.json`. Render changes in the diff are highlighted
   in pink. Rerun the workflow and confirm it updates the same summary.
   Dispatch with an old SHA and confirm it fails before capture.
5. For an inline preview, a maintainer can download the artifact and
   [attach the approved PNGs with GitHub CLI][github-media]. Native media
   uploads currently [require user credentials][github-app-media].
   The workflow uses the scoped Actions token for the summary and keeps
   the evidence behind repository access. Artifacts are requested with
   14-day retention and the summary displays the expiration GitHub reports.

The capture job has read-only repository access. A separate job validates PR
and repository identity, both revisions and artifact ownership before
publishing. The publisher checks repository visibility and current PR revisions
again before each comment write. GitHub does not offer a conditional issue
comment write on a PR revision, so each summary names the exact revisions it
covers. The workflow does not run the fixture project's build or tests.
Disable the repository variable to stop new runs and cancel any runs in
progress. The job conditions use the available workflow configuration.
GitHub writes the PR and issue comments separately. If either write fails,
rerun the workflow to reconcile both comments. To keep publication bounded,
threads with more than 1,000 comments require manual publication. A missing
or unsupported local asset fails the capture.

## Verify locally

Run these commands at the HexyBot repository root after the main setup.
Install Tesseract and make sure `tesseract` is on `PATH` for the OCR fixture.

```sh
npm ci --prefix runner/design --ignore-scripts
runner/design/node_modules/.bin/playwright install chromium
HEXYBOT_DESIGN_TEST=1 HEXYBOT_PLAYWRIGHT="$PWD/runner/design/node_modules/playwright" \
  node --test test/browser.test.ts test/design-evidence.test.ts
actionlint examples/design-review.yml
```

## Triage the findings

- **PR regression**. Show the affected user interaction and viewport on the
  PR. Review pixel changes in context. Intentional design changes can
  produce large diffs.
- **Existing bug**. Record steps, expected and actual results, the affected
  revision and reproduction evidence on an issue. Keep the original report
  in the issue and link the PR that verifies the repair. Use the existing
  [verified draft flow](drafts.md) after approval.
- **Design proposal**. Explain the usability impact and show the screenshot,
  pinned [Figma reference](gateway.md#native-figma-authorization) or an
  illustrative mockup. Ask the design owner to confirm the intended behavior.
  Automated accessibility results are advisory and cover a subset of
  accessibility concerns. An operator may use the existing
  [manual vision comparison](knowledge.md) with sanitized PNGs when
  the installation permits sending them to its configured provider.

## Approved previews and component stories

Use [named scenarios](../examples/design-scenarios.json) in
`.github/hexybot-design.json` on the default branch. At dispatch, choose
one scenario by name. Each scenario has its own PR summary. The original
single-scenario configuration still works without the dispatch input.

For an app preview, set `root` to the self-contained static output and
`entry` to the page to test. For Storybook, provide the static build from
both revisions at the configured root and set `story` to the story ID.
HexyBot opens that story's canvas and requires a visibility or text assertion
to confirm the expected UI loaded. Commit the static fixture or prebuilt output at the configured root on both
reviewed revisions. The example reads directly from the two checkouts.
It serves the supplied files locally and never runs their build scripts.

If the repository already has a Chromatic integration that publishes commit
statuses, set `HEXYBOT_DESIGN_CHROMATIC` to JSON with the project ID and
numeric GitHub status creator ID, such as
`{"project":"example-app-id","producer":12345}`. Find the creator ID and
project ID in a known good commit's status response. HexyBot shows the
latest matching **UI Tests** and **UI Review** statuses for the examined
head, with links to review them in Chromatic. The publisher accepts HTTPS
links to that project on Chromatic's own domain and leaves baseline approval
with the reviewers in Chromatic.

## Optional media

Enable `media.recording`, `media.trace`, or `media.chart` on a trusted
scenario to include a head WEBM recording, a Playwright trace ZIP, or a
comparison chart in the same private bundle. The head recording follows
the configured browser steps. The chart compares browser error counts and
the number of accessibility rules triggered. Use the pinned Playwright CLI
`show-trace` command to inspect a downloaded trace locally. Traces can contain
DOM snapshots and request data. Use synthetic fixtures and share the bundle
only with authorized repository readers.

## Opt-in merge gate

For a stable named scenario, set `HEXYBOT_DESIGN_GATE` to a policy such as
`{"scenario":"preferences-mobile","noNewOverflow":true,"maxChangedPixels":120}`.
Set one or more assertions. `noNewOverflow` rejects an overflow introduced
by the PR. `noNewBrowserErrors` rejects an increased error count.
`maxChangedPixels` sets an inclusive limit measured against the current
default-branch capture. Use a scenario with trusted fixtures and a stable
rendering environment.

The overflow assertion checks the final state after the configured steps.
Use a scenario that ends at the screen you intend to gate.

Dispatch the approved scenario against the current head. The gate publishes
a **HexyBot design gate / …** commit status with a context derived from the
policy. It marks the status pending before capture, then updates it on
completion. A failed capture produces a failure status. An interrupted
capture can leave the status pending until a rerun. It applies to PRs
against the current default branch only.

Verify the exact status context on a pilot PR, then require that context
in your GitHub branch rule. Choose GitHub Actions as the expected source
and require the branch to be up to date. Dispatch again when the head
changes. A policy change creates a different context. Update the required
branch rule to use the new context before relying on the new policy.
Removing the variable disables new gate runs. Remove its required status
from the branch rule separately.

## Propose a private issue

Set `HEXYBOT_DESIGN_ISSUE_PROPOSALS` and `HEXYBOT_LINEAR_QA` to `true` to
include a proposed issue payload when the browser report contains a
candidate defect and no issue is linked. Review the proposal, add the
expected behavior, and choose the screenshots to share. An allowlisted
maintainer can approve it through [the private Linear QA workflow](linear-qa.md).
The proposed request ID stays the same for a PR and scenario across reruns.

[github-media]: https://docs.github.com/en/github-cli/github-cli/attaching-files-with-github-cli
[github-app-media]: https://github.com/cli/cli/issues/14309
