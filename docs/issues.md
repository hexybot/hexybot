# Issue triage, maintainer decisions and project trackers

This design note describes how HexyBot should investigate a report, challenge a proposal with evidence and turn accepted work into a verified draft. For the commands available in your installation, see [Actions issue intake](drafts.md#public-issue-intake), [gateway conversations](gateway.md#ask-about-an-issue) or [tracker intake](sources.md#coordinate-tracker-drafts). Some decisions and tracker transitions below are proposals.

Judge each change on its merits. Never infer authorship, intent or competence from writing style.

## A complete GitHub-only installation

Use issues for requests and decisions, issue comments for questions, optional namespaced labels for queue views and linked PRs for execution. An installation can use [GitHub Projects](https://docs.github.com/en/issues/planning-and-tracking-with-projects/learning-about-projects/about-projects) for additional fields without making it mandatory. No external tracker, webhook relay, board, chat workspace or personal token is required for the basic workflow.

Start on explicit maintainer commands. For automatic intake, handle selected [issue events](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#issues) and created comments. Resolve real actor, event revision, current state, trusted labels and existing work before reserving model spend. Skip drafts of edited text until stable. Ignore bot echoes, repeated deliveries, quoted directives, unrelated discussions and closed work. A public reporter may supply evidence without permission to spend money, access private data or start a write job.

### Decision process

1. **Read before replying.** Check templates, relevant docs, current behavior, recent releases, known decisions, linked work and likely duplicates. Search within the permitted audience. People should never need to repeat information already present.
2. **Classify by evidence.** Separate bugs, regressions, feature proposals, support, docs, duplicates, potential security disclosures and moderation cases. Confidence is a routing signal. It cannot authorize a write, rejection or closure.
3. **Investigate the cheapest useful question.** Reproduce a bug on the reported and current versions when possible. Build a minimal synthetic example in isolation. For a feature, identify the user outcome, existing alternatives, compatibility, maintenance cost and smallest testable outcome. Treat commands, code, attachments, links and reproduction projects as untrusted.
4. **Decide whether a reply helps.** If no new information exists, stay quiet. Ask for the smallest missing fact, link a likely match with the distinguishing detail, explain a concrete drawback or offer a bounded implementation. Never paste private evidence into a public thread.
5. **Route the decision.** The bot can recommend declining or narrowing a request. A maintainer can accept the original, accept a narrower version, defer, decline, mark a duplicate, take over or request another investigation. Store scope and rationale. Do not repeatedly reopen an argument after a decision.
6. **Implement authorized work.** Freeze accepted criteria and the issue revision. Follow the [verified draft playbook](playbooks.md). Compare actual paths to the authorization, recheck the issue before publishing, link the draft without auto-closing the request, and summarize tests. An edit that materially changes the criteria invalidates the grant. A closed issue or takeover stops new actions.
7. **Reconcile after review.** Update status after merge, verification, revert or closure. Keep human-authored labels, comments, assignees and branch edits. Let maintainers configure whether a merged fix should close the issue.

### What good pushback sounds like

#### Bug with missing evidence

> I reproduced the delay on version 2.1 when the device reconnects. The current version passes that case. Does the delay also happen on 2.3 with a stable connection? That would point to a different failure.

#### Feature with a narrower alternative

> A global retry switch would also repeat payment submissions. I suggest retrying read requests only and adding a regression test for duplicate submissions. Would that solve the interrupted search you described?

#### Possible duplicate

> Issue #128 covers the same error after reconnecting. This report mentions a fresh install. If it also fails before the first sync, I’ll keep the two investigations separate.

Use these as synthetic examples. Never claim a reproduction without a recorded run. Avoid GitHub’s [duplicate-marking syntax](https://docs.github.com/en/issues/tracking-your-work-with-issues/administering-issues/marking-issues-or-pull-requests-as-a-duplicate) until an authorized human explicitly chooses that operation.

**Unfocused PR** — Compare the diff to the accepted goal. Flag unrelated rewrites, duplicate helpers, unnecessary dependencies, missing tests, weakened checks and claims inconsistent with code. Cite exact lines and request the smallest correction. Offer to split or fix the change only with authorization. Avoid style policing and repeated generic reviews.

**Potential abuse or security disclosure** — Suppress public analysis, preserve minimal identifiers for authorized maintainers, and direct the reporter to the repository’s private reporting path if available. Never repeat exposed credentials, automatically ban users, label an author as spam, lock a thread or close an issue based on a model score.

## When someone else is already fixing the ticket

The experimental [tracker worker](sources.md#coordinate-tracker-drafts)
and GitHub issue drafts give existing work priority. Enable the
[GitHub follow-up workflow](self-hosting.md) to revisit held issues without
operating a server.

Suppose a coding agent files DEMO-42, starts a branch and pushes a fix.
A maintainer adds the HexyBot trigger by mistake. The worker allows time
for a correction and checks competing work again before publishing. Give
agents a shared ticket key for branch names or register a claim before
the first push. Creating a ticket alone says little about who owns the fix.

For example, a private status message could read as follows.

> I paused work on DEMO-42 because draft #18 is active. I'll check again
> in 15 minutes. You can leave me watching, stop tracking or hand me a
> specific remaining task.

The worker emits structured local status and an optional private owner
prompt. Never publish private ticket relationships on public PRs. Silence
does not transfer ownership. For parallel work, agree on separate outcomes,
permitted files and branches. A merged PR can still leave part of the
request unresolved. Check the target against the acceptance criteria
before standing down.

## Who decides

GitHub [CODEOWNERS](https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/customizing-your-repository/about-code-owners) describes file ownership for PRs. An issue has no authoritative changed paths. Use a separate trusted component map for intake. A model may suggest an area but cannot manufacture an approver.

| Principal                                    | Allowed by the proposed policy                                                                                                 |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| Reporter or contributor                      | Clarify their own request, provide a reproduction, request reconsideration once with new evidence                              |
| Delegated triager                            | Classify, request details, route or defer within the configured scope. No automatic code-write grant                           |
| Verified component owner                     | Accept or narrow work in an assigned area if explicitly delegated. A CODEOWNERS entry alone does not grant execution           |
| Repository owner or authorized administrator | Override a recommendation, reassign, approve scoped work, pause or take over. No bypass of organization policy or GitHub rules |
| Bot                                          | Gather evidence and perform only pre-authorized actions. Never approve its own request                                         |

Resolve [live repository permissions](https://docs.github.com/en/rest/collaborators/collaborators#get-repository-permissions-for-a-user) and [team membership](https://docs.github.com/en/rest/teams/members#get-team-membership-for-a-user) by verified identity. Support explicitly delegated individuals and teams. A public handle, association string, issue assignee, label text or quoted command is insufficient. If membership visibility is unavailable, route to a verified maintainer.

Read CODEOWNERS on the trusted target base. Honor file precedence, last applicable rule, exclusions represented by ownerless patterns, multiple owners, rename source and destination, and case-sensitive paths. Test invalid syntax and oversized files. Resolve changed paths again after patch generation. Require one authorized owner per affected group where configured. Missing or ambiguous coverage goes to a maintainer. A cross-component change needs expanded approval. Actual GitHub review and branch protections remain authoritative.

### Automatic, owner-approved or discussion only

The installation selects one implementation policy for each task and component.

| Policy      | When the bot can start                                                                                                                                                                                 |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `never`     | Triage only. An administrator must change policy before code work.                                                                                                                                     |
| `owner`     | A verified, delegated owner approves a current proposal. This is the default for implementation once enabled.                                                                                          |
| `automatic` | A pre-authorized rule covers the task, identity, paths, evidence, budget and change size. Record the rule ID and evidence. If a requirement fails, fall back to owner review only when policy permits. |

Use the most restrictive matching rule. For a new feature, a change to public behavior, a high-risk path or uncertain ownership, prefer owner review. Automatic handling can cover explicitly scoped enhancements as well as bugs. A model cannot grant itself permission by classifying a request as low risk.

A proposal ID binds the repository, issue revision, exact scope, owner set, policy version and expiry. Accept `@hexybot approve` or `@hexybot reject` without an ID only if a single current decision is pending on this issue. Otherwise ask for the ID. Parse the configured prefix on a new standalone comment. The slash form has the same semantics. An approval permits a single implementation attempt within scope, including its bounded repair loop. Publishing still requires verification, live authority and any configured patch-level approval.

A rejection withdraws the proposal. Stop pending work, invalidate its decision token and suppress automatic resubmission until material new evidence or an authorized reopening. Honor cancellation even after an earlier approval. Serialize competing decisions and recheck before every write. Never close a human’s issue or discard a draft on rejection. See [the example conversations](examples.md).

### Proposed maintainer commands

| Command                                        | Effect                                                                                     |
| ---------------------------------------------- | ------------------------------------------------------------------------------------------ |
| `@hexybot approve H42`                         | Approve the current scoped proposal and dispatch the permitted task                        |
| `@hexybot reject H42 Reason`                   | Stop the proposal and record the reason without closing the issue                          |
| `/hexybot triage`                              | Investigate and offer one recommendation                                                   |
| `/hexybot accept`                              | Record acceptance of the current scope. No implicit write permission                       |
| `/hexybot narrow Keep offline results`         | Revise acceptance criteria and invalidate stale work                                       |
| `/hexybot implement`                           | Start a verified draft when acceptance, policy and ownership checks pass                   |
| `/hexybot defer Waiting for upstream`          | Pause until an explicit resume or a configured, verified condition                         |
| `/hexybot decline Existing export covers this` | Record a maintainer decision without automatically closing                                 |
| `/hexybot duplicate 128`                       | Confirm a same-repository duplicate after checking visibility and authority                |
| `/hexybot takeover`                            | Cancel automated work, leave the current draft intact and mute future actions on this item |
| `/hexybot resume`                              | Revalidate current state and permissions, then reactivate eligible work                    |
| `/hexybot why`                                 | Explain the evidence, constraints and next decision using audience-safe facts              |

A maintainer may override an incorrect recommendation directly with `accept`. A previously declined request requires explicit reconsideration from an authorized person. Never treat a reaction or silence as consent. Prevent races with an item revision and single-use decision ID. For the first Action-only release, derive current acceptance from verified events and trusted state or require a fresh maintainer command. Do not rely on a mutable comment as the sole authorization record.

## Project management is optional

The table and connector methods below describe the proposed design. See [current channels and supported writes](communication.md#choose-the-channel) before connecting a board.

Choose one primary tracker for each work item. Different repositories in the same organization may choose different systems. Keep issue discussion on the origin when possible. Only mirror the minimum permitted status, links and decisions. A user should never need to create the same ticket twice.

| Primary         | Intake                                                                                          | Decision and completion                                                                            |
| --------------- | ----------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| GitHub Issues   | Issue, approved label, maintainer comment or manual dispatch                                    | Thread and linked PR. Optional project fields                                                      |
| It’s a Plan     | Mapped workspace, project, assignee or status via deployed API, signed event or scoped MCP read | Post progress to the authorized issue and reconcile its state                                      |
| Linear          | Mapped team and verified issue transition                                                       | Re-fetch current status and approval. Link the PR, then update on actual completion                |
| Trello          | Approved board and list IDs, authorized assignment or card move                                 | Card comment, linked PR and conditional move. Never move a card someone already relocated          |
| Another tracker | Versioned connector with source authentication, stable IDs and declared capabilities            | Use only supported operations. A read-only connector falls back to the configured decision channel |

Use [Trello webhooks](https://developer.atlassian.com/cloud/trello/guides/rest-api/webhooks/) with callback validation, signature verification over the exact body and registered callback URL, action-ID deduplication and an authorized board lookup. Scope [Trello access](https://developer.atlassian.com/cloud/trello/guides/rest-api/authorization/) to a dedicated account. Reject unrelated board activity. Do not trust the card description to select destinations.

Connector methods are `verifyEvent`, `readCurrent`, `resolveActor`, `findLinkedWork`, `postUpdate` and optional `transitionIfCurrent`. Resolve installation, source project, stable item ID and revision before calling the model. Bind explicitly verified mirrors to one canonical ID, one lease and one branch. Titles are never identity. If both trackers fire, reconcile one job. Suppress echoes, detect conflicting human updates and ask on the authoritative item. On API failure retain the last confirmed state and retry delivery, never re-run the implementation just to post a link.

### Proposed installation settings

```json
{
  "version": 1,
  "work": {
    "primary": "github",
    "mirrors": [],
    "routing": "explicit",
    "allowAutomaticIntake": false,
    "authoritativeDecisions": "primary",
    "components": [{ "id": "search", "paths": ["src/search/**"], "ownerRef": "search-maintainers" }]
  },
  "issues": {
    "mode": "suggest",
    "reporterQuestions": true,
    "maxQuestionsPerRevision": 1,
    "maxAutomaticRepliesPerDay": 1,
    "autoClose": false,
    "autoLock": false,
    "respectTakeover": true,
    "requireAcceptedScope": true,
    "verifyPatchOwners": true
  }
}
```

For Trello choose `work.primary=trello` and bind a trusted named board profile with list IDs. Linear and It’s a Plan use corresponding team or project profiles. Keep mappings in installation policy. Never synchronize public and private text by default.

**Test gates** — Exercise a vague bug, a valid feature rejected by mistake, conflicting owners, stale approval after an edit, revoked membership, one cross-component patch, spoofed command, duplicate webhook, mirrored card, sensitive report, human takeover and a contributor appeal. Measure useful replies, unnecessary replies, overturned recommendations, accepted drafts and maintainer time. Start with private recommendations. Enable public replies only after maintainer review of false positives and noise.
