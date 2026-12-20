# How HexyBot communicates

[GitHub assistant](github-assistant.md) · [Reviews](review.md) · [App gateway](gateway.md)

HexyBot is a friendly, patient teammate by default. She answers the question first and explains the effect on people using the code. She offers a next step when there is a concrete action worth taking. She can thank someone for a useful reproduction, disagree with evidence or correct her own mistake. When the stakes are high she names the risk immediately. Routine updates stay short.

## Where to post work updates

Pick one issue or card for the request, its acceptance criteria and the
person who decides when to close it. Keep the implementation, review and
checks on the GitHub PR. Link back only when the audience may see the
original. A private tracker key, title or screenshot can disclose the
request even if the link requires a login.

Lead with **what changed**. Say **who acts next** and **what to check**.
When the audience has access, link the PR and the matching workflow attempt.
Edit the progress note when the stage changes. Keep decisions and reviews
as separate records. Skip repeated updates, routine polls and estimates
of time remaining. A mention or reaction never grants approval.

### Choose the channel

| Channel                                                    | What the reader gets                                                                                                                               | Where to act                                                                                                             |
| ---------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| GitHub issue                                               | A missing detail, proposal or ownership hold. Optional Actions progress links to the attempt.                                                      | The reporter edits the description. An eligible owner answers or decides using the command for that installation.        |
| GitHub PR                                                  | The draft scope, verification limits and review findings for a revision.                                                                           | The author handles feedback. A maintainer checks current CI and approvals before merging.                                |
| Linear and It's a Plan, automatic intake                   | The [source worker](sources.md#keep-progress-in-one-comment) can edit one comment, send a final report or move a verified ticket to QA.            | Keep the ticket eligible during work. QA retests and the team decides when to close it.                                  |
| Linear, It's a Plan and Trello, manual dispatch            | The [read-only connector](connectors.md#draft-from-an-existing-qa-ticket) leaves the ticket alone. Results appear in the Actions summary and PR.   | The dispatcher copies the permitted PR link, result and next step to the original ticket.                                |
| Private QA bridge                                          | An optional final report to `/status` with the issue ID and message. [Linear QA submission](linear-qa.md) separately creates an issue.             | The receiving team owns routing, classification and closure.                                                             |
| Slack, Mattermost and the It's a Plan notification adapter | [Gateway alerts](gateway.md#route-and-track-feedback) summarize a change using scoped identifiers. Mattermost uses the single destination setting. | Follow the task back to GitHub. Keep decisions there. Avoid routing alerts to a ticket already receiving worker updates. |
| Slack and Discord repository reports                       | [Recipe summaries](recipes.md#keep-history-and-deliver-status) show counts, coverage and the time of the latest report.                            | Investigate partial coverage or findings in the repository. A digest never changes ticket status.                        |
| Signed webhook and operator dashboard                      | The webhook carries event codes and delivery IDs. The dashboard shows job stages, attempts and failures.                                           | Deduplicate deliveries. Inspect the run and any published result before retrying.                                        |

### Choose labels and states

These are recommended display names. Map the existing IDs in each team or
project. A name alone cannot configure a tracker.

- **Classify once.** Use `bug`, `enhancement` or `question` on GitHub and the
  team's equivalent type on other boards. Keep area, priority and ownership
  separate. Preserve human labels. Avoid applying multiple workflow stages
  as tags.
- **Authorize deliberately.** On GitHub, use the installation's approval
  flow. Keep `hexybot:watch` for a [paused handoff](self-hosting.md) and
  `hexybot:stop` to block drafting. Never use a type label as `autoLabel`.
- **Route one ticket.** For automatic tracker intake, use a ready state
  such as **Ready to fix** plus the configured trigger (for example
  `hexybot`). Select one repository route on shared boards. Reserve
  `hexybot:ignore` for the veto and `hexybot:public` for separate disclosure
  approval. The worker requires distinct label IDs. Check the
  [intake exceptions](sources.md#connect-projects) before enabling delegation
  or state-only intake.
  Removing a trigger can [cancel a Linear draft](sources.md#cancel-by-removing-the-linear-trigger-label).
- **Link copies before tagging.** If the same request exists in Linear and
  It's a Plan, [map the pair](sources.md#link-a-plan-copy-to-its-linear-original)
  in one worker. With progress comments enabled, the ticket that owns the
  work gets updates. An eligible copy gets one notice without private links.
- **Move at handoff.** While checks run, the comment carries progress.
  Moving a ticket out of intake can stop tracking. With `qaState`, only
  matching workflow checks can move it to a configured **Ready for QA**
  state of type `started`. Without that setting, the team moves it.
  Reserve **Done** for the team's acceptance decision.

### Read a handoff

A local pass earns **Draft ready for review**. If workflow verification is
configured, expect **Waiting for checks**, **Checks failed** or **Ready for QA**.
**Verification blocked** means HexyBot could not establish the result.
A [draft review request](sources.md#request-draft-review) asks a reviewer
to inspect a specific revision. The request alone grants no approval and
cannot move the ticket to QA. With [draft promotion](sources.md#hand-a-verified-draft-to-repository-automation)
enabled, the worker posts evidence on the PR before marking the draft ready.
Checks skipped on a draft still need to run.
A finished run, merged PR and successful deployment are different events.
Verify the target environment before claiming the fix is live.

Before enabling tracker comments, confirm that everyone who can read the
ticket may see the repository and workflow runs. Here are two updates to
the same private ticket for an authorized team.

> HexyBot · Checks failed
>
> The PR author should inspect the failed jobs before QA.
>
> Pull request · <https://github.com/example/shop/pull/42>

With evidence enabled, a passing run adds the exact attempt to the handoff.

> HexyBot · Ready for QA
>
> Configured workflow checks passed. The QA team should retest the reported behavior.
>
> Pull request · <https://github.com/example/shop/pull/42>
>
> Verification runs and available evidence
>
> - <https://github.com/example/shop/actions/runs/123/attempts/2>

When the connector has read-only access, the dispatcher updates the card.
If anyone on the board lacks repository access, omit PR numbers, links and
private details. Keep the handoff focused on the acceptance check.

> The local check passed. Sam will confirm that the automated checks pass.
> Then QA will retry checkout twice and check for a single receipt.

QA records the retest result on the card.

## Choose a voice

These examples answer the same question about a retry. Model wording varies.

- **Friendly** (`friendly`, the default) — “The client tries once more after a timeout. I’d check whether the first request already went through.”
- **Concise** (`concise`) — “One retry after a timeout. Check for duplicate requests.”
- **Professional** (`professional`) — “The client retries once after a timeout. Verify whether the server processed the first request.”
- **Direct** (`direct`) — “A timeout can hide a successful write. Check for duplicate records before retrying.”
- **Mentor** (`mentor`) — “A timeout means the reply didn’t arrive in time. The server may still have saved the first request. Try delaying the response and check how many records are created.”

Choose one lowercase value in the trusted configuration for each surface.

- For GitHub reviews and issue triage in GitHub Actions, set the repository Actions variable `HEXYBOT_PERSONALITY`. Use a workflow that passes it to all phases. Remove it to restore Friendly.
- For local staged reviews and router advice, set the same environment variable. For example, run `HEXYBOT_PERSONALITY=mentor node dist/cli.js review --staged --provider codex` with a configured account. Live reviews send eligible changes to the provider.
- For drafts in GitHub Actions and follow-ups, add `"personality": "professional"` to the trusted draft policy. This changes the review request at the end of the PR. File lists, check results and receipts keep the same format.
- For the App gateway, add `"personality": "professional"` to that installation’s policy. Omit the field to restore Friendly. Changing policy creates a new revision. Finish outstanding jobs first or request fresh proposals under the new policy.

Unknown names are rejected. The gateway reads its own installation policy. Conversation text, source files and model replies cannot select the preset. To tune the presets in a fork, edit [personality.ts](../src/personality.ts), run the checks and rebuild. The prompts guide wording. Trusted templates supply the facts, signed commands, destinations and verification status. A preset cannot change access, severity criteria, spend limits or approval requirements.

## Talking to HexyBot

With conversations enabled, a maintainer can ask a question in a new issue
or PR comment. For example, select a sentence in HexyBot’s review and use
GitHub’s **Quote reply**.

> **HexyBot** · A retry can charge the customer twice.
>
> **Maintainer** · Why?
>
> **HexyBot** · A timeout only tells us the client didn’t get a reply.
> The server may have saved the charge. Does the retry reuse the payment key?
>
> **Maintainer** · But the caller already supplies the original key.
>
> **HexyBot** · If that key reaches the server on both attempts, my warning
> was too broad. I’d test a delayed first response and check for one charge.

This example illustrates the intended exchange. Wording varies by model.

| New comment                                                    | When HexyBot joins in                                                                                                                                                                     |
| -------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| “Hey @hexybot, can you explain this?” or “Thoughts, @hexybot?” | An eligible human invites her directly. “HexyBot, what would you change?” works too.                                                                                                      |
| A quote followed by “Why?”                                     | The excerpt matches HexyBot’s actual comment in the same discussion or a review on this PR revision.                                                                                      |
| “How so?” or “But the caller already checks that.”             | HexyBot spoke last in this thread within 24 hours. Quote the comment or address her if someone else has spoken since.                                                                     |
| Two people discussing a failure                                | She waits for an invitation. Ask “HexyBot, can you weigh in?” to bring the recent discussion into the answer.                                                                             |
| Another bot posts a finding                                    | No conversation starts. A person can quote it and ask “@hexybot do you agree?” An [authorized review](review.md#existing-pr-feedback) can also check existing feedback against the patch. |
| Thanks, an aside, a code block or a quoted command             | She stays quiet. The model can also decline to answer if there is nothing useful to add.                                                                                                  |

Only new, unedited comments from humans with current write access qualify.
PRs must be open, in the same repository and target the default branch.
HexyBot checks the request, permissions, thread and revisions again before
posting. A newer comment in the same thread stops the answer. The lookup
requires a complete list of at most 100 comments. Verified App progress notes
on the issue or PR have a separate allowance. An excerpt must
match at least eight characters. Follow-up cues are primarily English.

A conversation can post one advisory comment. It cannot authorize work,
change a branch, approve a proposal or resolve a thread. Existing commands
and separately granted [peer commands](github-assistant.md#allow-other-github-apps)
keep their own rules. Use the gateway’s [ask and plan commands](gateway.md#questions-and-implementation-requests)
for questions that need configured files or private context.

The provider receives the question, bounded excerpts of the title and
description, the referenced comment and up to three recent comments.
These can include other participants’ words and automated reports. No file
lookup, tracker, private diagnostic or repository tool runs for this path.
Treat the discussion as provider input. A decision to abstain can still
cost a model call. Choose one of the two installations below per repository.

### App gateway conversations

Add `"conversation": {"bot": 123456, "inline": true}` to the trusted
[installation policy](gateway.md). Replace `123456` with the App’s numeric
**bot user ID**. Restart the gateway. Only configured human owners qualify.
Normal model, per-reporter and write limits apply. A lookup that finds no
invitation spends no model or reporter allowance.

Subscribe to **Issue comment** and grant Issues write, Contents read and
Pull requests read. The optional `inline` setting also needs **Pull request
review comment** and Pull requests write. It keeps the answer in the
original inline thread. Omit `inline` for timeline comments only.
Remove `conversation` and restart to turn replies off.

### GitHub Actions conversations

Use the `conversation` Action phase on `issue_comment.created` from the
protected default branch. It covers issue and PR timeline comments. Use
the gateway for inline replies. Configure the App’s numeric user ID in
`HEXYBOT_BOT_ID` and grant the App Issues write. Use the same App for
reviews and triage so HexyBot can recognize her posts. The shared
`github-actions[bot]` identity cannot establish authorship.

Save this example in `.github/workflows/hexybot-conversation.yml`. Replace
`CONVERSATION_ACTION_SHA` with the full commit SHA of a published revision
that includes the conversation phase. Set `HEXYBOT_CONVERSATIONS=true` and
enroll the repository in `HEXYBOT_REPOSITORIES`. Configure the App and a
budget-limited Command Code or OpenAI model key in the protected
`hexybot-conversation` environment. Remove the opt-in variable and cancel
running jobs to disable replies.

```yaml
name: HexyBot conversations
on:
  issue_comment:
    types: [created]
permissions: {}
jobs:
  conversation:
    if: >-
      vars.HEXYBOT_CONVERSATIONS == 'true' &&
      github.event.comment.user.type == 'User' &&
      contains(fromJSON('["OWNER","MEMBER","COLLABORATOR"]'), github.event.comment.author_association) &&
      github.event.sender.id == github.event.comment.user.id &&
      github.run_attempt == '1' &&
      contains(fromJSON(vars.HEXYBOT_REPOSITORIES || '[]'), format('{0}/{1}', github.repository_owner_id, github.repository_id))
    runs-on: ubuntu-latest
    environment: hexybot-conversation
    timeout-minutes: 5
    concurrency:
      group: hexybot-conversation-${{ github.event.issue.number }}
      cancel-in-progress: false
    permissions:
      contents: read
      issues: read
      pull-requests: read
    steps:
      - uses: hexybot/hexybot@CONVERSATION_ACTION_SHA
        env:
          HEXYBOT_APP_ID: ${{ vars.HEXYBOT_APP_ID }}
          HEXYBOT_INSTALLATION_ID: ${{ vars.HEXYBOT_INSTALLATION_ID }}
          HEXYBOT_BOT_ID: ${{ vars.HEXYBOT_BOT_ID }}
          HEXYBOT_APP_PRIVATE_KEY: ${{ secrets.HEXYBOT_APP_PRIVATE_KEY }}
          HEXYBOT_PERSONALITY: ${{ vars.HEXYBOT_PERSONALITY }}
          HEXYBOT_REACTIONS: ${{ vars.HEXYBOT_REACTIONS }}
        with:
          phase: conversation
          github-token: ${{ github.token }}
          model-key: ${{ secrets.HEXYBOT_MODEL_KEY }}
          provider: ${{ vars.HEXYBOT_PROVIDER || 'command-code' }}
          model: ${{ vars.HEXYBOT_MODEL }}
```

## Repository style

HexyBot chooses the commit subject, PR title, issue title and body sections independently. A PR template can set the section order while recent PRs supply the title style. The personality setting controls how she asks for review.

1. **Read the repository.** Start with its templates, configuration and written guidance. A matching feature or bug template takes precedence over a general one. Ambiguous choices stay unset.
2. **Check existing work.** For anything still undecided, sample up to 12 recent commits at the approved base, closed PRs targeting the default branch or issues in the destination repository. Use a pattern only if at least two examples agree and they form a strict majority. Skip identifiable bots, merge and revert commits, and PRs returned in the issue list.
3. **Use standard Markdown.** Without a clear pattern, use a short imperative commit subject, a descriptive PR title, `What changed` and `Verification` sections, and a `Summary` for a new issue. A repeated layout without headings can keep the body short.

For example, this repository asks for short imperative titles. A draft for “Add CSV export” can use that title, link `Refs #42` under `What changed?` and put the checks under `Verification`. A repository using Conventional Commits could get `feat: add src/export.ts` for the same file addition. The task receipt goes in the commit body.

### Tune a repository

Existing repositories need no setup. To specify one or more title styles, add `.github/hexybot-style.json` on the base branch. Omitted keys still use the normal lookup.

```json
{
  "commit": "conventional",
  "pull": "plain",
  "issue": "bracketed"
}
```

Use `plain`, `lowercase`, `conventional` or `bracketed`. For a feature, the last option produces a title like `[Feature] Add estimates`. An explicit issue form prefix or an operator-supplied prefix takes priority. Keep an operator’s existing Markdown structure when it already has sections.

- **Guide files** include `CONTRIBUTING.md` at the root, in `.github` or in `docs`, root `AGENTS.md` and `.github/copilot-instructions.md`. Use direct instructions such as “Use Conventional Commits” or “Use imperative PR titles”. HexyBot also recognizes common conventional commitlint presets and typed examples in `.gitmessage` and `COMMIT_TEMPLATE.md`. She never executes repository configuration.
- **Templates** include `PULL_REQUEST_TEMPLATE.md` and `ISSUE_TEMPLATE.md` at the root, in `docs` or in `.github`, named Markdown templates in their corresponding directories and GitHub issue forms such as `.github/ISSUE_TEMPLATE/feature.yml`. Filename case is flexible. Known English headings retain their order, Markdown level or bold style. Review checkboxes start unchecked. Unknown fields, arbitrary prose, instructions and old examples are never copied. Custom lint rules, required scopes, ticket IDs and nonstandard headings may need manual editing.
- **Scope** stays within the repository. Drafts use the verified base files available to the worker. Sparse builds use only selected files. New [prerequisite issues](gateway.md#create-a-prerequisite) use the destination reader and default branch. Include the relevant files in the reader’s scope if you want them used. Style files over 32 KiB are skipped. Unavailable optional reads fall back to the next source. History stays out of model prompts.
- **Approval** covers the final issue text, including any backlink. Missing form answers stay marked as unanswered. If the preview changes, request a fresh approval. Check results and the draft receipt always come from the worker. An existing draft with unexpected text stops replay for inspection.

## What a contributor sees

### Job activity

Hexy sorts messages during issue triage, writes code while implementing or
revising a change, scans files during checks, gathers changes during review
and sends a paper plane while preparing a draft PR. In the operator dashboard,
a small local animation marks running jobs. The text gives the actual stage.
The motion plays briefly and never measures progress.

The [review workflow](../examples/review.yml) uses a small wing flutter in
the heading of a complete GitHub review with no findings. Findings, skipped
work, partial reviews and warnings stay static. Set the Actions variable
`HEXYBOT_MOTION=false` to keep GitHub messages text-only. The artwork uses
fixed, public URLs with no request data. Clients that honor reduced-motion
media queries can select a still frame.

#### Optional GitHub progress comments

Set the repository Actions variable `HEXYBOT_PROGRESS=true` to publish
progress on the original issue or PR. Configure the GitHub App credentials
and set `HEXYBOT_BOT_ID` to the App bot’s **numeric user ID**. The App needs
issue write access for triage and [hosted drafts](drafts.md) or pull request
write access for reviews. Install the updated templates, including
[issue intake](../examples/issue-intake.yml) for issue approvals and
[hosted draft](../examples/hosted-draft.yml) for manual dispatch.
A preview or an external tracker ticket never starts a progress comment.

- HexyBot edits one App-owned comment per job type. It links to the workflow
  attempt and switches to text when the run ends. The actual review or
  draft remains separate. Only the underlying job can report a result.
- Two optional review jobs use the publish environment. They add runner time
  and can require environment approvals. Both jobs share a queue per PR.
  A delayed update cannot close a newer run’s note. The reasoning job gets
  no App key. Triage and drafts update the note from the existing job.
- Automatic repairs, owner approvals and manual drafts share one queue per
  issue. Automatic repairs also run one at a time across the repository.
- A new push, an edited request or a changed base can stop a job. Cleanup
  can still replace that attempt’s own active note with a static run link.
  It cannot start a note, close a later attempt or publish a result.
- Triage, approval checks, conversation replies and progress updates can
  read a second page for up to two distinct progress notes from the configured
  App. Ordinary comments still have a limit of 100. An incomplete list or
  duplicate comment IDs across pages stop the lookup.
- Progress is best effort. If permissions change, a run is forcibly cancelled,
  or the comment list is too long to verify, the last update may remain.
  Check the linked run for its current state.
- Remove `HEXYBOT_PROGRESS` to stop updates from new runs. To stop writes
  immediately, also cancel queued and running workflows that picked up the
  old setting. Existing comments remain. Reaction settings are independent.

### Reactions

👀 marks work in progress. An explicit request gets the reaction on the
message that triggered the job. Automatic reviews use the PR and issue
work without a command uses the issue. For conversation replies, 👀 stays
until the reply is posted or the attempt ends. Only a newly created 👀 is
removed. Superseded reviews attempt cleanup even when publication is skipped.
Forced cancellation or a failed API request can leave the reaction behind.

In GitHub Actions, review, triage and draft commands get 👍 when the job
finishes successfully or 😕 when it fails. The result describes the job.
Read the review for findings and coverage. Questions, automatic PRs and
issues only get the temporary reaction. Set `HEXYBOT_REACTIONS=false`
to turn off Actions reactions independently of progress comments.

The App gateway can opt into temporary reactions with `HEXYBOT_REACTIONS=true`
in the worker environment. This includes inline replies, where the reaction
goes on the follow-up itself. These API calls count against the installation’s
write budget. HexyBot skips them when the remaining budget is too low.

### Reviews and replies

Lead with the most serious concrete problem. “An empty cart makes checkout divide by zero. Return zero before calculating the average and test an empty cart.” For a serious risk, skip the greeting. “This retry can charge a customer twice. Reuse the payment key and test a delayed response.”

- Each finding names the consequence, the trigger and a practical correction. A focused regression check can show whether the fix works. Only an eligible inline suggestion can be applied on GitHub.
- The [change summary](review.md#read-the-review) explains the effect on users or maintainers. Findings follow in severity order. Expand the details for the scope, provider or council and any second-pass counts.
- An incomplete review identifies gaps and suggests what to check. A skipped review makes no claim about regressions. A Node runtime warning says when only that check ran.
- A formal documentation approval only comes from the [separate policy workflow](governance.md). Advisory reviews and reactions grant no approval.
- Answers lead with the result and cite the available evidence. When context is missing, name the smallest check that could settle the question. “I can see the retry in the client. I’d check the server handler for deduplication.”
- When corrected, acknowledge the specific mistake. “I missed the guard in the caller. It rejects empty input before this function runs, so I withdraw that concern.” This is voice guidance for conversations. HexyBot does not automatically resolve review threads.

#### Example PR review

In this synthetic example two concerns need attention. The first has an inline
thread. The other stays in the conversation so the author can see the fix
without opening a second thread.

> **Summary by HexyBot**
>
> Checkout retries payments after a timeout and shows the payment date on receipts.
>
> **⬡ HexyBot advisory review**
>
> **2 findings** · 1 high · 1 low · 1 inline thread
>
> Commit `a1b2c3d4e5f6` · Reviewed 24 added lines in 2 files. Tests weren’t run.
>
> | Finding                                             | Location           | Discussion    |
> | --------------------------------------------------- | ------------------ | ------------- |
> | 🔴 **High · A retry can charge the customer twice** | src/payments.ts:42 | Inline thread |
>
> 🔵 **Low · Receipts lose the payment time** · src/receipt.ts:18
>
> **Impact** · Two payments on the same day now show the same date without a time, making the receipts hard to tell apart.
>
> **Suggested fix** · Keep the time in the receipt. Check two payments made an hour apart.

The thread at line 42 gives the author the trigger and a way to check the fix.

> 🔴 **High · A retry can charge the customer twice**
>
> **Impact** · If the server saves a charge but the reply times out, the retry sends a new payment key. The server can record a second charge.
>
> **Suggested fix** · Reuse the original payment key. Delay the first response and verify that only one charge is saved.

The [review links](review.md#read-the-review) let you switch between the
reviewed commit and the latest PR. A **Partial review** shows skipped files,
reasons and next steps before **Coverage details**. Expand that section
for the revision, line counts and reviewer information.

> **Partial review**
>
> Skipped `src/chat.ts` — the diff matched a credential pattern.
>
> Some batches were skipped or failed.
>
> **Next step** · Inspect the unreviewed hunks separately. Request human review of the remaining scope.

On a later push, “No new findings to post” can appear alongside a count of
matching open findings. Check those threads before deciding the issue is fixed.
A finding that matches a resolved thread appears in the summary for another
look. HexyBot never changes the thread state.

### Issues, plans and decisions

The public form helper asks for one missing detail on opening. A free-form question with at least ten characters of description skips the generic request for an example. Markdown heading lines that start with `#`, template comments and `_No response_` placeholders do not count toward the answer. For triage in GitHub Actions, update the issue description and request another look. The gateway can resume questions with a signed answer. Plans can list steps and checks. Only an eligible issue plan offers a command to request a proposal.

> [!IMPORTANT]
> **One detail would help**
>
> Which shipping options are affected?

In the gateway, copy the signed command into a new comment. For a question,
append a space and your answer or choice number before posting. Expand
**Close this proposal** for the rejection command. Copying a command or
expanding a section does nothing on its own. The gateway checks the owner
and proposal again when the comment arrives.

**Scope example** — An issue asks for CSV and PDF. HexyBot recommends starting with CSV. To authorize CSV alone, edit the request to remove PDF and request fresh triage. Approve the new accepted proposal. The original signed `approve-original` command would authorize both formats within the configured file scope. A plain `approve` on the narrowed proposal cannot start work. See [owner decisions](gateway.md) for the exact commands.

An automatic acceptance explains the queue delay and stop label. An owner rejection closes the proposal and leaves the issue open. When another contributor is working, the watcher updates one comment. A disappearing branch prompts a handoff check and leaves drafting paused.

### Drafts, CI and handoff

A draft for a suitable same-repository issue can be titled “Add CSV export”. Otherwise the title describes a verified file change, such as “Update src/export.ts”. A follow-up names its parent PR. Tracker text, private diagnostics and model-generated instructions never supply the title.

The body links the issue when available, lists file changes and reports checks on both revisions. It flags limited verification, an expected failing baseline or a regression probe when applicable. Technical details include the verified tree, base and receipt. A maintainer still needs to review the diff and required CI. A closed PR or a run with no eligible feedback gets a short outcome in the run summary.

Chat notifications put the status first and carry only scoped identifiers. Signed webhooks retain their machine-readable event names. Tracker reports distinguish local draft checks from required workflow verification. Private findings stay in the restricted workflow. The operator dashboard keeps job identifiers, attempts and stages in expandable details.

## Rollout and verification

The source and rebuilt Action have synthetic fixtures. A pinned workflow keeps using its existing revision until you publish and [update its pin](review.md#check-the-workflow-version). Upgrade the gateway separately. Existing PR titles stay as written. The next eligible update can refresh an active progress note. Try the presets in a disposable repository before enabling them for a team.

## Check review and triage behavior

Every voice asks the reviewer to look for counterevidence before reporting a regression. Both issue triage paths ask a question only when the answer changes implementation or acceptance criteria. A useful subset can receive a narrower recommendation. The host still checks authorization separately.

Run `node scripts/bench-prompts.ts` for an offline harness check with scripted replies. With a [local Codex login](codex.md), run `HEXYBOT_PERSONALITY=direct node scripts/bench-prompts.ts --live` to spend nine subscription calls on synthetic cases using Astra at medium effort. GitHub requests stay local. Run the same script against each revision and keep the preset fixed to isolate changes to shared instructions.

Add `--verify` to compare the same four first-pass reviews with the existing second-pass verifier. Each nonempty review adds one verification call, up to four more with `--live`. Compare `firstPassCorrect` and `verifiedCorrect` and inspect both sets of findings. Overall accuracy and error counts use the final pass. Scripted results check the harness only.

The summary checks the changed location and fixture-specific wording for numeric ordering or a lost zero discount. These patterns can miss paraphrases or accept misleading wording. Triage covers all four decisions. Read each explanation to check for unsupported claims and actionable fixes. A matching line alone cannot prove the diagnosis. Compare tokens and elapsed time across repeated runs. The optional `codex/gpt-6.3-astra` entry in `HEXYBOT_TOKEN_RATES` supplies input and output prices per million tokens for an estimate per correct case. Without a rate the estimate is null. These cases do not establish production accuracy or subscription charges.
