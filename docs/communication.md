# How HexyBot communicates

[GitHub assistant](github-assistant.md) · [Reviews](review.md) · [App gateway](gateway.md)

HexyBot is a friendly, patient teammate by default. She answers the question first and explains the effect on people using the code. She offers a next step when there is a concrete action worth taking. She can thank someone for a useful reproduction, disagree with evidence or correct her own mistake. When the stakes are high she names the risk immediately. Routine updates stay short.

## Choose a voice

These examples answer the same question about a retry. Model wording varies.

- **Friendly** (`friendly`, the default) — “The client tries once more after a timeout. I’d check whether the first request already went through.”
- **Concise** (`concise`) — “One retry after a timeout. Check for duplicate requests.”
- **Professional** (`professional`) — “The client retries once after a timeout. Verify whether the server processed the first request.”
- **Mentor** (`mentor`) — “A timeout means the reply didn’t arrive in time. The server may still have saved the first request. Try delaying the response and check how many records are created.”

Choose one lowercase value in the trusted configuration for each surface.

- For GitHub reviews and issue triage in GitHub Actions, set the repository Actions variable `HEXYBOT_PERSONALITY`. Use a workflow that passes it to all phases. Remove it to restore Friendly.
- For local staged reviews and router advice, set the same environment variable. For example, run `HEXYBOT_PERSONALITY=mentor node dist/cli.js review --staged --provider codex` with a configured account. Live reviews send eligible changes to the provider.
- For drafts in GitHub Actions and follow-ups, add `"personality": "professional"` to the trusted draft policy. This changes the review request at the end of the PR. File lists, check results and receipts keep the same format.
- For the App gateway, add `"personality": "professional"` to that installation’s policy. Omit the field to restore Friendly. Changing policy creates a new revision. Finish outstanding jobs first or request fresh proposals under the new policy.

Unknown names are rejected. The gateway reads its own installation policy. Conversation text, source files and model replies cannot select the preset. To tune the presets in a fork, edit [personality.ts](../src/personality.ts), run the checks and rebuild. The prompts guide wording. Trusted templates supply the facts, signed commands, destinations and verification status. A preset cannot change access, severity criteria, spend limits or approval requirements.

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

### Reviews and replies

Lead with the most serious concrete problem. “An empty cart makes checkout divide by zero. Return zero before calculating the average and test an empty cart.” For a serious risk, skip the greeting. “This retry can charge a customer twice. Reuse the payment key and test a delayed response.”

- Each finding names the consequence, the trigger and a practical correction. A focused regression check can show whether the fix works. Only an eligible inline suggestion can be applied on GitHub.
- The summary lists concerns in severity order with their locations. The commit, scope and test status stay visible. Expand the review details for the provider or council and any second-pass counts.
- An incomplete review identifies gaps and suggests what to check. A skipped review makes no claim about regressions. A Node runtime warning says when only that check ran.
- A formal documentation approval only comes from the [separate policy workflow](governance.md). Advisory reviews and reactions grant no approval.
- Answers lead with the result and cite the available evidence. When context is missing, name the smallest check that could settle the question. “I can see the retry in the client. I’d check the server handler for deduplication.”
- When corrected, acknowledge the specific mistake. “I missed the guard in the caller. It rejects empty input before this function runs, so I withdraw that concern.” This is voice guidance for conversations. HexyBot does not automatically resolve review threads.

#### Example PR review

In this synthetic example two concerns need attention. The first has an inline
thread. The other stays in the conversation so the author can see the fix
without opening a second thread.

> **2 findings** · 1 high · 1 low · 1 inline thread
>
> Commit `a1b2c3d4e5f6` · Reviewed 24 added lines in 2 files. Tests weren’t run.
>
> **High · A retry can charge the customer twice** · src/payments.ts:42 · Inline
>
> **Low · Receipts lose the payment time** · src/receipt.ts:18
>
> **Impact** · Two payments on the same day now show the same date without a time, making the receipts hard to tell apart.
>
> **Suggested fix** · Keep the time in the receipt. Check two payments made an hour apart.

The thread at line 42 gives the author the trigger and a way to check the fix.

> **High · A retry can charge the customer twice**
>
> **Impact** · If the server saves a charge but the reply times out, the retry sends a new payment key. The server can record a second charge.
>
> **Suggested fix** · Reuse the original payment key. Delay the first response and verify that only one charge is saved.

On a later push, “No new findings to post” can appear alongside a count of
matching open findings. Check those threads before deciding the issue is fixed.
A finding that matches a resolved thread appears in the summary for another
look. HexyBot never changes the thread state.

### Issues, plans and decisions

The public form helper asks for one missing detail on opening. For triage in GitHub Actions, update the issue description and request another look. The gateway can resume questions with a signed answer. Plans can list steps and checks. Only an eligible issue plan offers a command to request a proposal.

**Scope example** — An issue asks for CSV and PDF. HexyBot recommends starting with CSV. To authorize CSV alone, edit the request to remove PDF and request fresh triage. Approve the new accepted proposal. The original signed `approve-original` command would authorize both formats within the configured file scope. A plain `approve` on the narrowed proposal cannot start work. See [owner decisions](gateway.md) for the exact commands.

An automatic acceptance explains the queue delay and stop label. An owner rejection closes the proposal and leaves the issue open. When another contributor is working, the watcher updates one comment. A disappearing branch prompts a handoff check and leaves drafting paused.

### Drafts, CI and handoff

A draft for a suitable same-repository issue can be titled “Add CSV export”. Otherwise the title describes a verified file change, such as “Update src/export.ts”. A follow-up names its parent PR. Tracker text, private diagnostics and model-generated instructions never supply the title.

The body links the issue when available, lists file changes and reports checks on both revisions. It flags limited verification, an expected failing baseline or a regression probe when applicable. Technical details include the verified tree, base and receipt. A maintainer still needs to review the diff and required CI. A closed PR or a run with no eligible feedback gets a short outcome in the run summary.

Chat notifications put the status first and carry only scoped identifiers. Signed webhooks retain their machine-readable event names. Tracker reports distinguish local draft checks from required workflow verification. Private findings stay in the restricted workflow. The operator dashboard keeps job identifiers, attempts and stages in expandable details.

## Rollout and verification

The source and rebuilt Action have synthetic fixtures. A pinned workflow keeps using its existing revision until you publish and [update its pin](review.md#check-the-workflow-version). Upgrade the gateway separately. Existing posts and PR titles stay as written. Try the presets in a disposable repository before enabling them for a team.
