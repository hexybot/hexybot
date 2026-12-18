# Automation cookbook

These examples illustrate proposed workflows. The JSON describes a future installer. For current templates and their setup instructions, use the [GitHub workflow directory](README.md#set-up-github). For the self-hosted App, start with the [gateway policy](gateway.md#connect-a-repository).

## 1. A bug report becomes a tested draft while the maintainer is away

**Setup** — GitHub Issues is the tracker. The trusted maintainer has pre-authorized reproducible search bugs in a narrow set of paths. Public intake has a separate rate-limited service identity. A reporter cannot grant access by adding text to an issue.

```json
{
  "version": 1,
  "work": { "primary": "github", "allowAutomaticIntake": true },
  "issues": {
    "mode": "suggest",
    "requireAcceptedScope": true,
    "implementation": {
      "default": "owner",
      "rules": [
        {
          "id": "search-regressions",
          "kind": "bug",
          "component": "search",
          "decision": "automatic",
          "require": ["reproduced", "regression-test", "no-protected-paths"]
        }
      ]
    }
  },
  "tasks": { "implement": { "mode": "draft", "route": "builder", "triggers": ["accepted-issue"] } },
  "patch": {
    "allowed": ["src/search/**", "tests/search/**"],
    "maxFiles": 4,
    "maxChangedLines": 100
  }
}
```

**Reporter** — “Clearing the search field brings back the previous results.”

**HexyBot** — “I reproduced this when a slow request finishes after the field is cleared. I’ll add a regression test and keep results empty after clearing.”

The standing grant satisfies acceptance only inside its scope. HexyBot deduplicates the request, confirms the component against current code, proves the failure in an isolated fixture and records the grant ID. It patches the request handler, reruns the failing test and the search suite, then opens a draft and links it from the issue. If the change reaches shared networking code it pauses before publication and obtains the extra ownership decision. A failed test or a model recommendation alone cannot open the PR.

## 2. An owner approves a narrower feature

**Setup** — Features require owner approval. The installation maps the exports component to an authorized team. Automated analysis may recommend a solution. Only a verified decision can start implementation.

```json
{
  "version": 1,
  "work": {
    "primary": "github",
    "components": [
      { "id": "exports", "paths": ["src/exports/**"], "ownerRef": "exports-maintainers" }
    ]
  },
  "issues": {
    "mode": "suggest",
    "implementation": { "default": "owner", "rules": [] },
    "verifyPatchOwners": true
  },
  "tasks": { "implement": { "mode": "draft", "route": "builder", "triggers": ["accepted-issue"] } }
}
```

**Reporter** — “Add CSV export of every user field.”

**HexyBot** — “Exporting every field would expose private account metadata. I recommend exporting only the columns the current user can already see, with the existing row filters. I’ll test restricted roles, empty results and spreadsheet formulas. Proposal H42 is waiting for an exports owner.”

**Owner** — `@hexybot approve H42`

The decision authorizes the described attempt and a draft within policy. HexyBot verifies the owner’s live identity, rechecks the issue revision, releases the waiting state and starts a fresh worker. If a separate patch approval is required, the bot returns the tested patch digest before publishing. A decision about an issue never counts as PR approval.

**Alternative** — `@hexybot reject H42 Use the existing reporting API` stops the proposal, records why and leaves the issue open. An owner can ask for revision or take over. No runner waits for the reply.

## 3. A bot challenges a duplicate without shutting down discussion

**Setup** — Set the implementation default to `never` and turn on suggestions. HexyBot finds an existing issue involving reconnects but notices a fresh-install symptom. It asks for one distinguishing detail. If a human confirms the duplicate, HexyBot links the existing work. It never closes on similarity alone. An authorized maintainer can instead accept a separate investigation.

## 4. Port upstream behavior without undoing local work

**Setup** — Register an upstream alias, trusted read-only source, last reviewed ref, local invariants and a weekly scan. Enable reports automatically and require owner approval for ports.

The scan finds five commits. Two features already exist locally, two conflict with an intentional offline design, and one fixes stale responses. The bot recommends the last change with upstream evidence and a local test plan. A maintainer approves that candidate. HexyBot reimplements the behavior with the current local API, tests offline behavior, preserves attribution and opens one draft. The next scan skips the same candidate. See the [upstream playbook](playbooks.md).

## 5. Route a ticket from another system

**Setup** — Choose one primary tracker. Match stable identifiers, never labels copied into a description.

| Tracker     | Accepted trigger                                           | Reply destination           |
| ----------- | ---------------------------------------------------------- | --------------------------- |
| GitHub      | Verified maintainer approval on an issue                   | Same issue and linked draft |
| Linear      | Authorized transition to the mapped ready state            | Linked Linear issue         |
| It’s a Plan | Assignment to the configured agent in the selected project | Original task               |
| Trello      | Card enters the approved list from a permitted board       | Same card                   |

A scoped diagnostic tool returns a redacted error summary. HexyBot reproduces the failure with synthetic data. A private code change stays private. One approved Slack, Mattermost or signed webhook destination receives the draft link. If the user mirrors the card into GitHub, the canonical task key keeps the second event from starting another fix.

## 6. Repair a stalled dependency update

**Setup** — Subscribe to completed checks on verified Dependabot PRs. Enable automatic classification and a single optional retry for transient infrastructure failures. Approve only tested patch-level compatibility changes in the permitted directories.

When the suite breaks because a library removed an API, HexyBot identifies the broken caller, tests the migration and proposes a companion draft. If the only blocker is a required human review, it reports that fact and exits without paying for another build. A sensitive advisory follows the private reporting path.

## Common controls

The installation registry supplies agent profiles, component owners, credentials, spending limits and verifier commands separately. Reject configurations with missing bindings. All routes obey the [same settings](configuration.md), [ownership checks](issues.md) and [question policy](integrations.md). The mention prefix is configurable text. Use `/hexybot` as the default command until a suitable bot identity is configured.
