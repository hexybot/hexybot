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

## Reproduce a reported browser bug

The [issue intake workflow](../examples/issue-intake.yml) can verify an
operator-defined symptom against real repository files on GitHub-hosted
Linux. The [checkout workflow](../.github/workflows/goal-qa.yml) exercises
that verifier in Docker with a simulated issue, model and GitHub publisher.

1. Follow [issue intake setup](drafts.md#public-issue-intake). Pin both
   HexyBot checkouts to the same reviewed commit containing this change.
   Keep automatic bugs disabled while configuring the policy.
2. Build the [verifier](../runner/browser-repair.Dockerfile) from a trusted
   HexyBot checkout on Linux. Test it with the commands below. Publish the
   reviewed linux/amd64 image to an operator-controlled public registry and
   put its immutable registry digest in the draft policy's `image`. The
   image must also support the project's normal offline `check`.
3. Adapt the [repair rule](../examples/browser-repair.json) and set
   `HEXYBOT_REPAIR` to its JSON. Scope the policy to the same single
   editable path. Keep the probe in the verifier image. Set `root` to a
   static asset directory, `entry` to an HTML path under it, `steps` to
   one to eight exact button names and `output` to a unique visible CSS
   target. Choose distinct initial, broken and fixed text. Use a terminal
   status that represents completion. The check cannot verify backend state.
4. Enable automatic bugs only for this approved rule. A newly opened human
   bug report must include the reproduction and expected/actual sections
   and match the configured signature. For the example, press Save on the
   home page and report “Saving shows Lost instead of Saved”. Reporters
   cannot set selectors, commands, the repair goal or file permissions.

```sh
npm ci --ignore-scripts
docker build -f runner/browser-repair.Dockerfile -t hexybot-browser:smoke runner
HEXYBOT_BROWSER_REPAIR_IMAGE=hexybot-browser:smoke node --test --test-name-pattern="matching issue triggers" test/drafts.test.ts
```

The verifier runs offline twice per revision. It checks the initial text
before the last click, then samples for 3.5 seconds. The final result must
remain unchanged for at least the last 500 ms. Later updates are outside
this window. Two broken results
return 42 and allow generation after ordinary baseline checks. Two fixed
results return zero. Other results, missing assets and page errors block
the draft. Review the proposed patch before merging. Disable the rule with
`HEXYBOT_AUTO_BUGS=false`. Live issue publication remains unverified.

## Proposed extensions

Evaluate more held-out tasks before generalizing from this fixture.
Keep visual model input disabled until redaction, injection screening
and retention controls have been tested. Require separate authorization
for consequential actions. Reuse the observation and click interface for
simulators after validating device isolation. Free-form issue interpretation and live backend interactions remain outside this workflow.
