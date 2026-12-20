# HexyBot artwork

| [Organization avatar](organization-avatar.png)                                              | [Flat avatar](github-avatar.png)                                     | [Transparent mark](logo.png)                                                 |
| ------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| <img alt="Yellow HexyBot with mint eyes on navy" src="organization-avatar.png" width="168"> | <img alt="Flat HexyBot on mint" src="github-avatar.png" width="168"> | <img alt="HexyBot with a transparent background" src="logo.png" width="168"> |
| 800 × 800 PNG                                                                               | 900 × 900 PNG                                                        | 1254 × 1254 PNG                                                              |

Use the square avatar for organization profiles. Keep both wings and antennae inside the crop. The [original flat artwork](avatar.png) is also available. Write **HexyBot** in prose and `hexybot` in commands and configuration.

[![HexyBot horizontal wordmark and Git branch](banner.png)](banner.png)

## Documentation illustrations

The [offline review example](review-example.svg) illustrates the JSON finding from the [README exercise](../README.md#try-it-offline). The [review workflow](review-flow.svg) shows which job has each credential. The [draft workflow](draft-flow.svg) shows the two checks required by the default approval policy.

The diagrams are standalone SVG files. Edit the text and shapes directly, keep a short title and description in each file, and update the Markdown alternative text if the behavior changes.

## Job motion

The motion assets in `assets/motion` use the transparent mark. Each scene has a light
and a dark GIF and a matching first frame in PNG. Play each GIF once at
360 pixels wide, except for the 28-pixel heading icon. Keep the status in
adjacent text. See [Job activity](../docs/communication.md#job-activity)
for the workflow controls.

| Scene     | Job stage                     |
| --------- | ----------------------------- |
| `plan`    | Triage                        |
| `build`   | Implementation and revision   |
| `check`   | Baseline and candidate checks |
| `branch`  | Code review                   |
| `deliver` | Draft publication             |
| `flutter` | Complete, clean review        |
