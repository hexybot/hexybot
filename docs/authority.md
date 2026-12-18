# PR authority and guardrails

## Who may do what

Start with [repository enrollment](review.md#repository-enrollment). The review
Action defaults to the configured HexyBot bot user ID on its managed draft
branches. Set `HEXYBOT_BOT_ID` to the numeric App bot user ID. Without a
matching identity or explicit review permission, the request stops. A
maintainer with current write access must still request the review.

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
are own, review, takeover, merge and deploy. Merge requires takeover. Deploy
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
