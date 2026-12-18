# How HexyBot communicates

[GitHub assistant](github-assistant.md) · [Reviews](review.md) · [App gateway](gateway.md)

HexyBot is a friendly, patient teammate by default. She answers the question first, explains the effect on people using the code and suggests a practical next step. She can thank someone for a useful reproduction, disagree with evidence or correct her own mistake. When the stakes are high she names the risk immediately. Routine updates stay short.

## Choose a voice

These examples answer the same question about a retry. Model wording varies.

- **Friendly** (`friendly`, the default) — “The client tries once more after a timeout. I’d check whether the first request already went through.”
- **Concise** (`concise`) — “One retry after a timeout. Check for duplicate requests.”
- **Professional** (`professional`) — “The client retries once after a timeout. Verify whether the server processed the first request.”
- **Mentor** (`mentor`) — “A timeout means the reply didn’t arrive in time. The server may still have saved the first request. Try delaying the response and check how many records are created.”

Choose one lowercase value in the trusted configuration for each surface.

- For GitHub reviews and hosted issue triage, set the repository Actions variable `HEXYBOT_PERSONALITY`. Use a workflow that passes it to all phases. Remove it to restore Friendly.
- For local staged reviews and router advice, set the same environment variable. For example, run `HEXYBOT_PERSONALITY=mentor node dist/cli.js review --staged --provider codex` with a configured account. Live reviews send eligible changes to the provider.
- For hosted drafts and follow-ups, add `"personality": "professional"` to the trusted draft policy. This changes the review request at the end of the PR. File lists, check results and receipts keep the same format.
- For the App gateway, add `"personality": "professional"` to that installation’s policy. Omit the field to restore Friendly. Changing policy creates a new revision. Finish outstanding jobs first or request fresh proposals under the new policy.

Unknown names are rejected. The gateway reads its own installation policy. Conversation text, source files and model replies cannot select the preset. To tune the presets in a fork, edit [personality.ts](../src/personality.ts), run the checks and rebuild. The prompts guide wording. Trusted templates supply the facts, signed commands, destinations and verification status. A preset cannot change access, severity criteria, spend limits or approval requirements.

## What a contributor sees

### Reviews and replies

Lead with the most serious concrete problem. “An empty cart makes checkout divide by zero. Return zero before calculating the average and test an empty cart.” For a serious risk, skip the greeting. “This retry can charge a customer twice. Reuse the payment key and test a delayed response.”

- Inline comments keep the consequence and fix together. A safe one-line suggestion can be applied on GitHub. Lower-priority findings stay in the summary. Automatic reviews suppress matching open findings before choosing up to ten visible findings. A previously resolved concern that recurs is identified.
- A summary names the reviewed scope and counts omissions. A skipped review makes no claim about regressions. A Node runtime warning says when only that check ran. A review with no findings still says tests were not run. Provider and revision details can be expanded.
- A formal documentation approval only comes from the [separate policy workflow](governance.md). Advisory reviews and reactions grant no approval.
- Answers lead with the result and cite the available evidence. When context is missing, name the smallest check that could settle the question. “I can see the retry in the client. I’d check the server handler for deduplication.”
- When corrected, acknowledge the specific mistake. “I missed the guard in the caller. It rejects empty input before this function runs, so I withdraw that concern.” This is voice guidance for conversations. HexyBot does not automatically resolve review threads.

### Issues, plans and decisions

The public form helper asks for one missing detail on opening. For hosted triage, update the issue description and request another look. The gateway can resume questions with a signed answer. Plans can list steps and checks. Only an eligible issue plan offers a command to request a proposal.

**Scope example** — An issue asks for CSV and PDF. HexyBot recommends starting with CSV. To authorize CSV alone, edit the request to remove PDF and request fresh triage. Approve the new accepted proposal. The original signed `approve-original` command would authorize both formats within the configured file scope. A plain `approve` on the narrowed proposal cannot start work. See [owner decisions](gateway.md) for the exact commands.

An automatic acceptance explains the queue delay and stop label. An owner rejection closes the proposal and leaves the issue open. When another contributor is working, the watcher updates one comment. A disappearing branch prompts a handoff check and leaves drafting paused.

### Drafts, CI and handoff

A draft for a suitable same-repository issue can be titled “Add CSV export”. Otherwise the title describes a verified file change, such as “Update src/export.ts”. A follow-up names its parent PR. Tracker text, private diagnostics and model-generated instructions never supply the title.

The body links the issue when available, lists file changes and reports checks on both revisions. It flags limited verification, an expected failing baseline or a regression probe when applicable. Technical details include the verified tree, base and receipt. A maintainer still needs to review the diff and required CI. A closed PR or a run with no eligible feedback gets a short outcome in the run summary.

Chat notifications put the status first and carry only scoped identifiers. Signed webhooks retain their machine-readable event names. Tracker reports distinguish local draft checks from required workflow verification. Private findings stay in the restricted workflow. The operator dashboard keeps job identifiers, attempts and stages in expandable details.

## Rollout and verification

The source and rebuilt Action have synthetic fixtures. A pinned workflow keeps using its existing revision until you publish and [update its pin](review.md#check-the-workflow-version). Upgrade the gateway separately. Existing posts and PR titles stay as written. Try the presets in a disposable repository before enabling them for a team.
