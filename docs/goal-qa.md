# Goal-driven checkout QA pilot

Add the exact owner and repository ID pair to the
[enrollment list](review.md#repository-enrollment).
Run **Checkout QA pilot** from GitHub Actions or change a covered runner
path in a PR. The [workflow](../.github/workflows/goal-qa.yml) uses a fresh
GitHub-hosted Ubuntu machine, Node 24 and locked Chromium tooling. It needs
read-only contents access and no secrets, user device, login or live store.
Download the three-day checkout-qa artifact for the JSON report.

## Reproduce from a public checkout

Use a disposable Linux runner with Node 24. Run from the repository root.

```sh
npm ci --prefix runner/design --ignore-scripts
runner/design/node_modules/.bin/playwright install --with-deps --only-shell chromium
export HEXYBOT_PLAYWRIGHT="$PWD/runner/design/node_modules/playwright"
node --test test/goal-qa.test.ts
node runner/goal-qa.mjs > checkout-report.json
node runner/goal-qa.mjs --replay checkout-report.json
```

The [fixture](../runner/goal/index.html) changes a button's label in place.
The explorer includes the first 128 characters of visible text in its
control identity. It spends one probe on Help before following the checkout
flow. The guided chooser skips Help.
The offline chooser matches the goal to currently available labels. Each
method gets up to three exploration steps per case. Explorer steps count
probes, excluding clicks to restore a previous state. A pending outcome means
incomplete coverage. The report counts detections on one seeded case and
false positives on one clean control. Timings include browser startup and
exclude independent replay. Zero provider cost excludes Actions minutes.

The [driver](../runner/goal-qa.mjs) limits clicks to approved, visible,
enabled buttons. It stops on repeated observations or exhausted budget.
The report stores a replay step list of approved button labels. The fixed
Playwright driver executes the list and checks the total. Two fresh runs must agree on
each fixture. The seed charges $10 and the corrected control charges $8.
Unknown totals, inconsistent results and browser failures block success.
CLI failures identify the operation without printing raw exceptions or paths.
Only synthetic action names and outcomes leave the browser in the report.
Treat artifacts from PRs as untrusted. They grant no approval to publish.

## Optional Gemini evaluation

On a trusted disposable checkout with an operator-supplied
`GEMINI_API_KEY`, run `node runner/goal-qa.mjs --gemini` after setup.
Keep credentials out of PR jobs. Gemini 3.1 Flash-Lite receives the
synthetic objective and available approved labels only. Each call has
a ten-second timeout and a 128-token output cap, with at most six calls.
Charges may apply. Unknown cost is recorded as null. The provider cannot
supply selectors, change the expected total or decide the verdict.

## Proposed extensions

Evaluate more held-out tasks before generalizing from this fixture.
Keep visual model input disabled until redaction, injection screening
and retention controls have been tested. Require separate authorization
for consequential actions. Reuse the observation and click interface for
simulators after validating device isolation. Real issue intake, automatic
repairs and PR publication remain outside this synthetic workflow.
