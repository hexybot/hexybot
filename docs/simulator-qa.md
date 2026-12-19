# Simulator QA pilot

Use a disposable iOS simulator or Android emulator to reproduce a seeded
checkout bug. The iOS fixture hides **Place order** at an accessibility text
size. The Android fixture exercises the same journey and serves as a control.
Both builds use synthetic data and have no backend.

## Run the fixture

Use Node 24 and a booted, dedicated test target. Install Maestro 2.14 for
iOS replays or when using the Maestro driver on Android. The pilot installs and replaces its fixture app and changes the device's text size.
Use an iOS simulator with an iOS 17 or newer runtime, or an Android emulator with
API 36, a JDK, SDK Platform 36 and Build Tools 36.0.0. Set `ANDROID_HOME`
on Android hosts. Pass a new output directory on each run.

```sh
node runner/mobile/pilot.mjs ios "$IOS_SIMULATOR_ID" ./ios-checkout-evidence
HEXYBOT_ANDROID_DRIVER=uiautomator node runner/mobile/pilot.mjs android "$ANDROID_EMULATOR_ID" ./android-checkout-evidence
```

Maestro runs the shared flow on iOS. Android can run that flow with Maestro
or the equivalent UI Automator replay shown above when Maestro cannot
connect to the emulator. Each replay opens Checkout, captures the screen
and checks whether
**Place order** can be reached and displays **Order confirmed**. A successful
check for an absent button records the reported symptom. Two agreeing
replays yield `reproduced` or `not reproduced`. Opposite outcomes yield
`flaky`. Missing captures, a failed launch, or an unexpected flow failure
yield `blocked`. The pilot exits successfully when iOS reproduces the bug
only on the seeded build and Android completes checkout on both builds.

The output contains `result.json`, a Markdown report and any PNGs captured
before a failure or after a successful checkout. A per-device reservation
under `~/.hexybot/simulator-locks` prevents overlapping runs under the same
user account. After an interrupted process, confirm all its device commands
have stopped before removing its stale reservation directory. The report records the fixture commit, device profile, runtime,
text size, driver and Actions attempt when available. The seeded and fixed builds
come from the same fixture commit. A modified checkout is recorded in the
report. Dispose of the pilot device when finished.

## Run it from GitHub Actions

Copy the [dispatch example](../examples/simulator-qa.yml) into a private
disposable repository with the fixture files. Set `HEXYBOT_SIMULATOR_PILOT`
to `true`. Enroll that repository by adding its numeric `owner_id/repository_id`
to the `HEXYBOT_REPOSITORIES` JSON array. Provision runner labels in `HEXYBOT_IOS_PILOT_RUNNER` and
`HEXYBOT_ANDROID_PILOT_RUNNER`. Set the corresponding booted target IDs in
`HEXYBOT_IOS_PILOT_DEVICE` and `HEXYBOT_ANDROID_PILOT_DEVICE`.
Restrict those runners to the pilot repository. The workflow runs trusted
default-branch code and uploads screenshots and results for seven days.

## Use evidence in an app repository

Keep build commands, device profiles, routes, synthetic fixtures and
assertions in the app repository. On a bug report, run the reported profile
first and replay the same assertion on the candidate. For design review,
take base and head captures on the same profile and attach a visual diff
where it helps. Use a clip if the defect depends on motion. Keep visual
differences advisory until a human reviews them or a configured assertion
fails. Use native test frameworks for platform-specific paths, and route
hardware-dependent reports to a physical device or manual QA.

An approved [verification workflow](sources.md#route-verification-to-different-machines)
can publish capture bundles as Actions artifacts. Add `"evidence": true`
to its suite to include the matched Actions attempt URL in the HexyBot
verification summary and any configured tracker status comment or feed
report. Enable `statusComment` if a `qaState` handoff should include
the link on the ticket. Reviewers can also reach that run through the PR
check. For an inline report, a maintainer
can use [GitHub PR artifacts](https://docs.github.com/en/pull-requests/how-tos/review-pull-requests/adding-artifacts-to-a-pull-request)
and attach the screenshots to a report for the tested commit. On a private
Linear issue, an approved integration can use [Linear file uploads](https://linear.app/developers/how-to-upload-a-file-to-linear).
Keep media accessible only to its intended audience and report artifact
expiry. A tracker link does not grant access to the GitHub repository.

The dispatch example demonstrates two builds of the fixture. Use the
app's real PR base and head plus reviewed tests for merge checks. Keep
tracker and PR write credentials out of jobs that run candidate code.

## Optional device farms

The experimental [farm runner](../runner/mobile/farm.ts) runs one reviewed
suite per invocation. It has offline coverage with fake CLIs. Live provider
runs remain unverified. Keep using the local pilot for the seeded bug.
A farm pass means the provider CLI returned success for the configured
suite. It does not classify a reproduction or perform a visual comparison.

| Target                      | Runner            | Selection                                                                          |
| --------------------------- | ----------------- | ---------------------------------------------------------------------------------- |
| Local simulator or emulator | Local pilot above | Booted target ID                                                                   |
| Firebase Test Lab           | gcloud            | Android virtual or physical model, or physical iOS model, plus OS version          |
| Sauce Labs                  | saucectl          | Reviewed Espresso or XCUITest configuration with supported virtual or real devices |

Use Node 24 and copy the runner from a reviewed HexyBot revision into a
trusted job. Install only the selected provider CLI at a pinned version.
Run from a clean staging directory. The following commands are alternatives.

### Firebase Test Lab

Authenticate gcloud with a dedicated test project identity. Choose the model
and version from `gcloud firebase test android models list` or its iOS
equivalent. Check the device type in the catalog before committing a profile.
Stage [Android instrumentation](https://docs.cloud.google.com/sdk/gcloud/reference/firebase/test/android/run)
APKs at `build/app.apk` and `build/test.apk`, or an
[iOS XCTest bundle](https://docs.cloud.google.com/sdk/gcloud/reference/firebase/test/ios/run)
at `build/xctest.zip`. The runner rejects linked build directories and
linked or non-regular files. Prevent concurrent writes to the staging
directory throughout validation and upload.

```sh
node runner/mobile/farm.ts firebase-android "$PROJECT" "$ANDROID_MODEL" "$API_LEVEL"
node runner/mobile/farm.ts firebase-ios "$PROJECT" "$IOS_MODEL" "$IOS_VERSION"
```

### Sauce Labs

Start with the [native suite examples](https://docs.saucelabs.com/mobile-apps/automated-testing/espresso-xcuitest/).
Place the reviewed config in `.sauce/android.yml` or `.sauce/ios.yml`.
Name the selected suite `hexybot` in each config. The runner passes
`--select-suite hexybot`. Point it at the staged app and tests, select explicit devices and limit
concurrency. Require [synchronous execution](https://docs.saucelabs.com/dev/cli/saucectl/run/)
with failures propagated. The runner explicitly sets zero suite retries and disables dry runs and
asynchronous mode. Disable any retries in the native tests as well.
Supply `SAUCE_USERNAME` and `SAUCE_ACCESS_KEY` only to that step.

```sh
node runner/mobile/farm.ts sauce android
node runner/mobile/farm.ts sauce ios
```

### Connect to verification

Use a separate [approved workflow](sources.md#route-verification-to-different-machines)
for each independently routed suite. For example, replace 789 with the
workflow ID and match the farm job name exactly.

```json
{
  "verification": [
    {
      "workflow": 789,
      "paths": ["android/**", "src/**"],
      "jobs": ["Android device farm"],
      "dispatch": { "inputs": {} },
      "evidence": true
    }
  ]
}
```

1. Build the exact candidate SHA on a disposable runner without farm
   credentials. Use reviewed assertions and synthetic accounts. Never
   sign with production keys.
2. In the trusted farm job, verify artifact provenance for this run, attempt
   and SHA before recording the required verification step. Transfer only
   expected regular files. Keep the runner, tests where possible, CLI,
   configuration and device choices under operator control. Never run
   candidate scripts or load candidate configuration on the credentialed host.
3. Run the chosen command as a required step. The runner suppresses CLI logs,
   waits up to 30 minutes and fails on errors without retrying. Check the
   private provider dashboard before rerunning. A remote job may still be
   running and accruing charges. Limit device minutes and data retention per
   installation. App binaries, test data and captures may leave GitHub.

Actions reruns are blocked by default, even on a fresh host. Before
retrying, check all earlier sessions for that run and wait for completion
or cancel them and confirm termination. Only then set the protected
environment variable `HEXYBOT_FARM_RECONCILED` to the run ID and next
attempt separated by a colon (for example `123:2`). Pass it to the step
from operator-controlled storage. Never generate it automatically from
the workflow context. This is a manual confirmation. The runner cannot
cancel remote sessions or detect duplicates across new dispatches or
local invocations. Apply the same reconciliation procedure there.

The evidence link opens the Actions attempt. Provider media stays with
the provider. Overlapping verification rules require all matched workflows
to pass. Remove the farm rule and disable its workflow to roll back.
No farm is selected by default.

### Optional MCP diagnostics

[BrowserStack App Automate MCP](https://www.browserstack.com/docs/browserstack-mcp-server/tools/app-automate)
includes session inspection and actions that can start tests. For private
review context, use the existing [scoped MCP grant](knowledge.md#connect-an-mcp-tool)
only with a compatible endpoint that enforces read-only access. For example,
an operator adapter could expose a fixed `get_session_summary` tool with a
preselected session ID and return only sanitized failure categories.
That adapter is a proposal. Keep execution credentials separate and never
use a model or an MCP reply to satisfy a required job.
