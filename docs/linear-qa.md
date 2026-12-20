# Linear QA intake in GitHub Actions

Already have a QA ticket? [Start a verified draft](connectors.md#draft-from-an-existing-qa-ticket)
directly from the existing ticket. Leave this workflow disabled unless your
QA system needs a way to create a new Linear issue through GitHub.

The [opt-in workflow](../examples/linear-qa.yml) accepts a GitHub
`repository_dispatch` event and creates one issue in a configured private Linear
team. It checks the event repository and the current GitHub repository ID and
visibility. It authorizes GitHub's authenticated human sender by numeric user
ID. GitHub provides the sender outside the dispatch payload. The credential's
Linear organization and the destination team's ID and privacy must match policy.

The submission does not set a workflow state or labels. The receiving team
should confirm the issue type, owner and reproduction before applying any
[trigger or route](communication.md#choose-labels-and-states). Keep new
submissions outside automatic intake until someone has reviewed them.

## Configure

1. Copy the example into `.github/workflows/` on the default branch of a
   dedicated private repository containing this source. Restrict access to
   trusted staff and protect the default branch.
2. Set the `LINEAR_API_KEY` Actions secret to a personal API key restricted to
   the intended Linear team, with permission to read and create issues.
3. Set the `HEXYBOT_LINEAR_QA_POLICY` Actions variable to JSON with the private
   GitHub repository's numeric `repositoryId`, 1–100 numeric GitHub user IDs
   in `staffIds`, and lowercase Linear UUIDs in `organizationId` and `teamId`.
4. Set `HEXYBOT_LINEAR_QA` to `true` to enable the job.

## Dispatch

Send the following JSON as an allowlisted user to
`POST /repos/{owner}/{repo}/dispatches` on the GitHub API. Confirm the repository
is private before submitting QA text. GitHub receives the payload before the
workflow runs, so keep access to the repository and its Actions runs restricted.

```json
{
  "event_type": "hexybot-linear-qa",
  "client_payload": {
    "request_id": "qa-2026-001",
    "title": "Review the test checkout flow",
    "description": "Synthetic QA notes from the staging environment."
  }
}
```

A request ID is 1–64 lowercase ASCII letters, digits, underscores or hyphens
and starts with a letter or digit. The title is single-line and limited to
200 UTF-8 bytes. The description is limited to 8,192 UTF-8 bytes. Keep
credentials and customer data out of dispatch payloads.

The runner derives an issue UUID from the GitHub repository ID, Linear
organization ID and request ID. A repeat submission with the same IDs resolves
to the original issue, including archived issues. If create fails or its
response is lost, the runner revalidates scope and looks up the same UUID.
If the issue still cannot be confirmed, retry with the same request ID and
payload. Use a new request ID for a separate QA issue. Changing the configured
team within the same organization causes a retry to fail if the original issue
is in the previous team.

The workflow logs only fixed status messages. It reads GitHub repository
metadata and sends QA content only to Linear's API. Keep the Linear team
private and review its integrations and automations for downstream sharing.
GitHub and Linear access settings can change after validation.

## Copy approved design screenshots

To let the same allowlisted staff submit screenshots into the configured
private team, set `"designMedia": true` in `HEXYBOT_LINEAR_QA_POLICY`.
Set `HEXYBOT_DESIGN_ISSUE_PROPOSALS` to `true` to include a suggested issue
payload in design reviews with observed defects and no linked issue.
Review the proposed issue text and the individual PNGs first. The suggested
dispatch works without media. To approve screenshots, include the optional
`client_payload.evidence` field in the request.

```json
{
  "event_type": "hexybot-linear-qa",
  "client_payload": {
    "request_id": "qa-design-001",
    "title": "Investigate overflow in the mobile preferences fixture",
    "description": "At 375 px the save control extends beyond the viewport.",
    "evidence": {
      "run_id": 123,
      "artifact_id": 456,
      "pull": 7,
      "attempt": 1,
      "base": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      "head": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
      "files": ["before.png", "after.png", "diff.png"]
    }
  }
}
```

Get the run and artifact IDs from the private artifact link and use the
attempt number and exact base and head SHAs from that capture. Include the
`scenario` field for a named scenario. The source workflow must be installed as
`.github/workflows/design-review.yml` in the same repository. HexyBot only
accepts the selected images from a successful default-branch run. The
selected PNGs must total at most 256 KiB and their source archive must be
at most 32 MiB. For a larger recording or trace, run the approved scenario
with optional media disabled before selecting screenshots. Use only synthetic
fixtures approved for that private Linear team's audience. Linear ingests the PNGs
from [embedded image data](https://linear.app/developers/how-to-upload-a-file-to-linear)
into its private storage. The issue can be retried with the original
request ID without creating a second issue.

## Offline verification

```sh
node --test test/linear-qa.test.ts
actionlint examples/linear-qa.yml
```
