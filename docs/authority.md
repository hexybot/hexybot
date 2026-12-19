# PR authority and guardrails

## Who may do what

Start with [repository enrollment](review.md#repository-enrollment). The review
Action defaults to the configured HexyBot bot user ID on its managed draft
branches. Set `HEXYBOT_BOT_ID` to the numeric App bot user ID. Without a
matching identity or explicit review permission, the request stops. A
maintainer with current write access can request a review or trigger an
[enabled automatic review](review.md#automatic-reviews). A repository can
also [allow specific bots](github-assistant.md#allow-other-github-apps)
to request a default review on the same eligible PRs.

For organization grants, create `hexybot.json` at the root of the organization's
dedicated `.github` repository. Protect its default branch. Give the selected
repositories a read-only `HEXYBOT_ORG_READ_TOKEN` scoped to contents of that
policy repository. Replace all example IDs.

```json
{
  "ownerId": 12,
  "repositories": {
    "42": { "review": true },
    "57": { "own": true, "review": false, "takeover": false }
  }
}
```

Review grants advisory review on other same-repository PRs. It never grants
authority to take over, merge, deploy, dismiss reviews or resolve discussions.
An absent entry with a configured token stops the request. Without a token
the only available scope is own work. Set `HEXYBOT_DISABLE` to a JSON array
such as `["merge","deploy"]` to remove permissions locally. Supported flags
are own, review, takeover, repair, merge and deploy. Merge requires takeover. Deploy
requires both. Use repository-scoped, protected credentials. Repository
administrators who can replace a privileged workflow or its secrets remain
part of the trust boundary.

## Configuration in a pull request

The Action uses an issue comment on the default branch. It requires that
branch's workflow SHA to match the current PR base. The policy reader checks
the organization identity and resolves its default branch to a commit before
fetching policy. A policy revision change invalidates the prepared review.
The PR head and merge ref never select policy. Proposed control files are
excluded from review model input, including renames. Review them manually.
The follow-up reader has no write permission and its result cannot authorize
a merge. Protect all workflows and environment secrets separately.

## CODEOWNER takeover

Install the separate [takeover workflow](../examples/takeover.yml) and
[follow-up reader](scenarios.md#follow-another-reviewer). Restrict the
`hexybot-takeover` environment to the protected default branch. Never grant
branch protection bypass. Require independent approvals, conversation
resolution, up-to-date checks and review of workflow and policy changes
in GitHub. Use trusted CI producers. An App ID alone cannot distinguish two
GitHub Actions workflows with the same job name.

Add the PR number to the repository's `HEXYBOT_FOLLOW.tracked` array. Require
at least one independent owner approval and one check. Grant `takeover` in
the organization's policy for that repository. Add `repair`, `merge` and
`deploy` individually only when intended. The repository's `HEXYBOT_TAKEOVER`
variable should start with observation only.

```json
{ "repoId": 42, "repair": false, "merge": false }
```

A human with current write access must own every changed path under the
default branch's `.github/CODEOWNERS`, including both names of a rename.
Use a global star or absolute paths. Last matching ownership applies.
Takeover accepts direct handles. For team owners configure a dedicated
`HEXYBOT_MEMBER_READ_TOKEN` with organization member read access in
the takeover environment. The ordinary repository reader must list teams.
Only visible same-organization teams with write access and an active
membership qualify. More than eight lookups, incomplete lists, unsupported
patterns or missing access stop takeover. Other draft paths still require
direct owners. The PR must be open, same-repository
and target the default branch. Changes to GitHub control files, recognized
agent instructions, protected paths and ambiguous pages block automation.

Post `@hexybot takeover HEAD_SHA BASE_SHA` as a new comment, replacing both
values with the full commit IDs. Check both SHAs before consenting. Each
command authorizes the enabled operations for that revision for up to 48
hours. Delete the request or reply `@hexybot cancel` as the requester to
stop future attempts. Cancel running jobs for immediate intervention. A
moved base or head requires a new command. Only one active request is
supported in the first and only page of up to 100 issue comments.

The job exits when waiting. A successful follow-up run associated with
exactly one tracked PR can wake it. It independently reloads the request,
current authorization and GitHub evidence. Set `recover` to true in
`HEXYBOT_TAKEOVER` for manual dispatch or twice-daily missed-event
recovery on one to ten explicitly tracked PRs. This spends short runner
jobs even if no request is outstanding. It reads the existing request
from GitHub and never extends its original expiration. Remove completed
PRs from the list. Leave recovery disabled for event-only operation. No review is dismissed, edited
or marked resolved by takeover.

- Repair requires the repository switch and an approval-mode draft policy
  permitting the requester and only paths already in the PR. It opens a
  separate verified draft targeting the PR branch. It never pushes to the
  contributor's branch. Apply the repair and request takeover again for the
  new head. A failing baseline blocks publication unless the approved verifier signals the expected regression.
- Merge requires both switches, a protected branch, clean mergeability,
  required green checks, independent approval and no pending reviewers,
  teams or formal changes requested. It uses a SHA-bound squash merge.
  After an ambiguous merge response, HexyBot checks the exact PR again.
  An observed merge cannot establish the actor and never triggers deployment.
  Unknown results require inspection before a retry.
- Deployment also requires a trusted `release` object with `enabled`, fixed
  workflow ID, path and required checks as in [governance](governance.md).
  It uses the returned merge commit and rechecks the default tip. If the
  merge commit has no green checks yet, dispatch stops. Use protected
  manual release after CI. A dispatch receipt does not prove deployment.
  Enable Actions write permission only for deployment.

GitHub checks and writes are separate calls. Branch protections and
environment rules must enforce the same requirements independently.
A review approval, label, model answer or successful workflow alone never
authorizes takeover.

## Guardrail design and limitations

The controls below apply to the review and takeover paths. Independent
gateway and tracker installations need their own policies and credentials.

| Threat                                          | Control                                                                                                                               | Remaining limitation                                                                                      |
| ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| A proposed workflow or policy grants new rights | Read the central policy at its default tip. Check command and base independently. Never load PR configuration                         | Protect the actual workflow and environment at the GitHub level                                           |
| Hidden instructions in a ticket or review       | Reject recognized hidden HTML, role tags, control characters and instruction overrides in task text. Treat other content as untrusted | Legitimate template comments can block a request. Encodings and natural language can evade pattern checks |
| Malicious diff or specialist report             | Validate paths, line anchors, schema and output. Keep approval, credentials, verification and publication in host code                | Findings can be incorrect. A model can still propose harmful logic                                        |
| Reviewer or CI event requests a write           | Re-fetch the current PR, exact unedited comment, direct owner, head, base, policy and checks                                          | GitHub's separate calls are not atomic                                                                    |
| A tool or test leaks data                       | Use a digest-pinned offline Docker verifier with separate trees. Keep optional ACP agents and connectors restricted separately        | The verifier does not sandbox a separately installed agent. Runner isolation still matters                |
| Poisoned feedback becomes permanent policy      | Require maintained input, deduplicate per PR, expire after at most 90 days and select only fixed reminders                            | The operator must check feedback provenance                                                               |

[GitHub Copilot's agent risk guidance](https://docs.github.com/en/copilot/concepts/security-governance-and-network-settings/risks-and-mitigations)
describes write-access gates and hidden comment filtering.
[OpenAI Codex](https://developers.openai.com/codex/agent-approvals-security/)
and [Claude Code](https://code.claude.com/docs/en/security) separate approval
decisions from restrictions on execution. [OWASP's prompt injection guide](https://cheatsheetseries.owasp.org/cheatsheets/LLM_Prompt_Injection_Prevention_Cheat_Sheet.html)
recommends layered input and output controls with least privilege. HexyBot
uses those principles without assuming the model can reliably recognize
every attack. GitHub documents [base-branch ownership](https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/customizing-your-repository/about-code-owners)
and [head-pinned merges](https://docs.github.com/en/rest/pulls/pulls#merge-a-pull-request).

Before a private pilot, run the synthetic authority, GitHub, findings,
remediation, governance, draft and automation tests. Repeat revocation,
late-review, changed-policy, ambiguous-write and cleanup cases in a
disposable private repository before enabling writes on real work.

## Failed checks during takeover

Repair tasks include the failing check names, app IDs, available run IDs
and conclusions for the pinned head. HexyBot compares this evidence again
before acting. A changed failure set stops the repair. Raw logs stay out
of the prompt. For small conflicting or behind PRs, enable `refresh` alongside
`repair` in `HEXYBOT_TAKEOVER` to request a verified replacement draft.
The policy must cover exactly the modified files, at most eight, and
the full diff must fit the 3,900-character task limit. A passing default
branch baseline is required. The original branch stays intact. Compare
the drafts to check that the replacement preserves the contributor's
intent and attribution before deciding which PR to merge.

### Maintaining an authorized PR

The following optional `HEXYBOT_TAKEOVER` fields require an active owner
request and the repair grant. Each operation rechecks the request.

- `sync: true` asks GitHub to update a mergeable branch marked behind,
  supplying the expected head SHA. Acceptance ends the run. A changed head
  requires a new takeover request. GitHub chooses the base at execution time.
- `requestReviewers: ["login"]` requests up to five independent owners
  when a clean, ready PR needs owner approval. Each login must resolve to an
  allowed human with write access. Existing requests and current reviews
  are skipped. GitHub sends its usual notifications.
- `inlineFeedback: true` with repair enabled includes current-head inline
  comments from allowed reviewers on changed paths. These are untrusted
  leads for a verified follow-up draft. REST comments can include resolved
  discussions. This flow neither resolves them nor overrides merge gates.
