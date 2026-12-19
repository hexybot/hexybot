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
