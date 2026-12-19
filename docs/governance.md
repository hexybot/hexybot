# Optional approvals and release dispatch

Keep normal CI and deployment workflows in charge by default. Install the
[manual workflow](../examples/governance.yml) only on a protected default
branch. Restrict the `hexybot-review` and `hexybot-release` environments to
that branch and configure required reviewers where available. The job names
alone do not establish protection.

Set `HEXYBOT_GOVERNANCE` as a trusted repository variable. Replace every
example ID, path and check name with a local value. Omit an unused operation.

```json
{
  "repositoryId": 123,
  "operators": [101],
  "review": {
    "enabled": false,
    "installation": 234,
    "bot": 345,
    "owners": [102, 103],
    "reviewers": [],
    "approvals": 1,
    "paths": ["docs/setup.md"],
    "checks": [{ "name": "Project checks", "app": 15368 }]
  },
  "release": {
    "enabled": false,
    "workflow": 456,
    "path": ".github/workflows/publish.yml",
    "checks": [{ "name": "Project checks", "app": 15368 }]
  }
}
```

Run the workflow as an allowlisted repository admin. Supply the exact 40-digit
commit SHA and, for review, the PR number. Leave Apply unchecked for a dry run.
Writes require both Apply and the operation's enabled flag. Reruns are denied.
Use unique check names and protect CI definitions. Check names and App IDs do
not identify a specific workflow file.

## Documentation review

Configure the App ID variable and private key secret as for drafts in GitHub Actions.
Use the App bot's numeric user ID in `bot`. Owners are trusted human reviewer
IDs, reviewers are required external bot IDs. Require at least one independent
owner on the current revision. Only existing allowlisted Markdown files under
`docs/` can be modified. Drafts, fork heads, bot authors, change requests and
incomplete reads block publication. Approval names the inspected commit.
Keep stale-review dismissal enabled where available. The bot never merges.

## Release handoff

Use a dedicated, active target workflow with a required string input named
`sha`. The target must independently check the current default branch SHA,
deploy that exact commit and enforce its own environment approvals. The
default branch can move between API calls. A successful dispatch only means
GitHub accepted the request.

Each attempt creates a reservation branch named
`hexybot/release-<workflow-id>-<sha>` before dispatch. Protect these refs
against modification and deletion and exclude them from deployment triggers.
Duplicate claims stop. If a run fails after reservation, inspect target run
history before manual recovery. Deleting the ref permits another dispatch.

The approval job requires confirmed mergeability, including on its final
read before approval. Unknown mergeability requires a new check.

## Reconcile a release

Use a read-only GitHub token in `GH_TOKEN` and run
`node scripts/release-evidence.ts /private/receipt.json`. Supply a trusted
JSON object with repo, numeric repository id, sha, numeric workflow ID in
workflow, workflow file path in path and numeric run ID in run. Check the
actor and dispatch provenance separately before trusting this run ID.
The command checks the reservation, repository, default branch, workflow,
event and revision. Reruns fail closed. Exit 0 confirms workflow success,
2 means pending or unsuccessful, and 1 means missing or inconsistent evidence.
This does not dispatch again or establish deployment health.

To require a health check as well, add this field to the trusted receipt.

```json
{
  "health": { "job": "health", "step": "Verify served revision" }
}
```

Use the display names from the trusted target workflow. The verifier
requires one matching job from the same run attempt and commit, with one
matching step. Both must finish successfully. Skipped steps, duplicate
names and incomplete job lists fail verification. Keep the run within
100 jobs. Configure the step to query the intended service, compare the
served revision with the expected commit and exit nonzero on any error.
Protect the workflow and probe code. This records what the step observed
at rollout time. It cannot establish ongoing availability.
