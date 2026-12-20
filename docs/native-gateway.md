# Cloudflare-native gateway

The native intake pilot runs on Workers and SQLite-backed Durable Objects.
It uses no Docker image or persistent filesystem. It is the first part of a
proposed native gateway. The existing Node gateway and Cloud preview remain
available during evaluation.

## Try signed intake

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/hexybot/hexybot)

This installs the intake Worker in your Cloudflare account. Create a
dedicated GitHub App and configure its secrets after deployment. Keep using
the [Node gateway](gateway.md) if you need the operator dashboard or durable
job execution outside GitHub Actions.

Use a separate Worker and synthetic data. The configuration does not include
secrets or repository routes.

```sh
wrangler deploy --dry-run
```

From the same account, deploy the dedicated pilot Worker and enter a unique
webhook secret of at least 32 characters at the secret prompt. At the second
prompt, paste the synthetic repository route as compact JSON.

```sh
wrangler deploy
wrangler secret put HEXYBOT_WEBHOOK_SECRET
wrangler secret put HEXYBOT_ROUTES
```

```json
[{ "installation": 123, "repoId": 456, "repo": "example/test" }]
```

Use the HTTPS Worker origin printed by Wrangler. Run this in Bash and enter
the same pilot secret at the hidden prompt. The secret stays out of the
request output and command arguments.

```bash
(
  set -o pipefail
  read -r -p 'Pilot Worker origin: ' hexy_pilot_origin || exit 1
  read -rs -p 'Pilot webhook secret: ' hexy_pilot_secret || exit 1
  printf '\n'
  printf '%s' "$hexy_pilot_secret" | node --input-type=module -e '
    import { readFileSync } from "node:fs";
    import { createHmac } from "node:crypto";

    const secret = readFileSync(0, "utf8");
    const body = JSON.stringify({
      action: "opened",
      installation: { id: 123 },
      repository: { id: 456, full_name: "example/test" },
      issue: { number: Date.now() },
    });
    const signature = createHmac("sha256", secret).update(body).digest("hex");
    for (const expected of [202, 204]) {
      const response = await fetch(new URL("/github", process.argv[1]), {
        method: "POST",
        headers: { "x-github-event": "issues", "x-hub-signature-256": "sha256=" + signature },
        redirect: "error",
        body,
      });
      console.log(response.status);
      if (response.status !== expected) process.exit(1);
    }
  ' "$hexy_pilot_origin"
)
```

For GitHub delivery testing, use a dedicated test GitHub App with only the
**Issues** webhook event selected. Set its webhook URL to the pilot Worker's
`/github` endpoint and give it a secret used only by that App and Worker.
The signature authenticates the payload body. The Worker uses the unsigned
`X-GitHub-Event` header to select events, so the App's subscription limits
the event types sent to this endpoint.
[GitHub webhook events and payloads](https://docs.github.com/en/webhooks/webhook-events-and-payloads)

Before triggering an issue event, run the `wrangler secret put HEXYBOT_ROUTES`
command above again. Replace the synthetic entry with the test App's actual
installation ID (`installation.id`), repository ID (`repository.id`), and
repository full name (`repository.full_name`). Open a new issue in that
repository and check the App's delivery log for a 202 response. Redeliver the
same event and expect 204.

`GET /healthz` reports Worker liveness. `POST /github` verifies the GitHub
signature against the bounded request body. It only records opened, edited
and reopened GitHub issues on an approved repository. A Durable Object per
installation and repository stores the issue number, action, receipt time
and body digest. It stores no raw webhook body. Byte-identical bodies for
the same repository collapse into one receipt. The first returns 202 and
later copies return 204, even if their unsigned delivery IDs differ. This
pilot counts distinct signed payloads. Invalid signatures return 401, and
missing or empty route configuration returns 503 for a signed issue event.
Old receipts are removed on the next write after their seven-day retention
window. There is no public receipt read endpoint.

For a signed delivery returning 503, look for the fixed route-configuration
or receipt-storage warning in Workers Logs. The pilot disables invocation
logs and emits no webhook bodies, repository identifiers, secrets or
exception text.

## Proposed production rollout

Keep the public gateway modules in HexyBot and paid billing and entitlement
code in the private hosted repository. The hosted Worker should package a
pinned shared revision and verify a live entitlement before admitting work.
Selections and test purchases in the preview never grant admission.

Port job leases, reservations, checkpoints and publication receipts to
SQLite-backed Durable Objects behind the shared queue interface. Keep
the current authorization and verifier checks at dispatch and publication.
Before switching traffic, test invalid grants, duplicate deliveries, lost
responses, restart recovery and two installations with different policies.
A receipt alone never starts a job or authorizes publication.

Keep the preview Worker and its D1 data available until the replacement has
verified GitHub sign-in, repository access and signed webhook delivery.
Keep execution disabled during storage migration and make cutover reversible.

## Run an approved draft through GitHub Actions

The gateway can dispatch the existing verified draft workflow on a
disposable repository. GitHub Actions checks the approved baseline and
candidate using the repository's pinned verifier. Cloudflare stores intake
and dispatch receipts. The Worker needs no model key or GitHub write token
for source files.

1. Install the [updated workflow template](../examples/hosted-draft.yml)
   as `.github/workflows/hosted-draft.yml` on the test repository's default
   branch. Follow the [verified draft setup](drafts.md#run-a-draft-entirely-on-github-actions)
   for enrollment, draft policy, model and publication. Restrict default
   branch changes to trusted maintainers. Set `HEXYBOT_GATEWAY_ACTOR` in
   GitHub Actions and on the Worker to the dispatch App's exact bot login,
   such as `hexybot-native-intake-pilot[bot]`.
2. Subscribe the dedicated test App to **Issues** and **Issue comment**, with
   read access to Issues and write access to Actions. Install it only on the
   test repository. Set `HEXYBOT_APP_ID` and `HEXYBOT_PRIVATE_KEY` on the
   Worker from that App's settings and keep its webhook secret separate.
3. Add the following `draft` field to the test repository's entry in
   `HEXYBOT_ROUTES`. Use the GitHub numeric IDs of the owners allowed to
   request drafts. The Worker resolves the live default branch through
   GitHub. The workflow also checks its own owner list and live access.

   ```json
   { "draft": { "owners": [42] } }
   ```

4. Run the Actions preview for the test issue with Approval and Gateway
   comment blank. Post `@hexybot approve <preview digest>` as an enrolled
   owner. The gateway forwards the issue and comment IDs. The workflow
   independently reads the unedited comment and verifies its author,
   digest and default branch revision before work and again before
   publication. If the policy requires multiple owners, use distinct
   owners posting the same digest.

An accepted dispatch returns 202. A repeat delivery of a confirmed comment
returns 204. If the gateway cannot confirm the dispatch, it returns 503.
Redelivery checks for the matching GitHub Actions run without starting a
second one. If GitHub never accepted the dispatch, verify that in Actions
before posting a fresh approval. GitHub queues up to 100 runs per issue.
A configured owner can rerun a failed run while its approval is still
fresh. For canceled runs or approvals older than 24 hours, get a fresh
preview before approving again. Remove `draft` from the route to stop new
gateway dispatches. Disable the workflow or revoke its publication App
access to stop GitHub publication.

## Follow bot pull requests from a private runner

This optional read-only monitor reports a next step. It does not review
code, grant approval, push repairs, change draft status or merge.

1. Generate a different random 32-byte key for each enabled repository.
   Put its 64 lowercase hex digits in the route’s `inboxKey` in the
   `HEXYBOT_ROUTES` secret and in the matching runner’s
   `HEXYBOT_INBOX_KEY`. Keep it separate from the webhook signing secret.
   Omit the field to disable the inbox.
2. Subscribe the App to pull requests, reviews, review comments, review
   threads, issue comments and check runs or suites. Signed events are
   hints. The receiver retains only a payload digest, PR number, receipt
   time and acknowledgement flag for seven days, pruning on use.
   Completed checks without one associated PR rely on polling.
3. Set `HEXYBOT_SOURCE_READ` to a repository-scoped read token for PRs
   and checks. Give the runner a trusted private JSON policy. Replace
   the sample numeric IDs with your installation, repository, bot user,
   owner, independent reviewer and check publisher IDs respectively.

   ```json
   {
     "origin": "https://intake.example.org",
     "installation": 123,
     "repo": "example/product",
     "repoId": 456,
     "branch": "main",
     "author": 101,
     "owners": [102],
     "approvals": 1,
     "reviewers": [103],
     "checks": [{ "app": 104, "name": "CI" }]
   }
   ```

4. Schedule one non-overlapping `node scripts/pr-inbox.ts policy.json inbox.sqlite`
   per repository with persistent private storage. It saves up to 50 event
   hints locally before acknowledging them, then also scans open PRs to
   recover missed notifications. Large repositories resume from the next
   page after each ten-page scan. A failed scan does not block pending
   reads. Unavailable results identify the operation and a safe category
   such as `access` or `transient` without including response bodies.
   It checks the configured bot, same-repo
   branches and live head before reporting. An unavailable read exits
   nonzero and retains pending work. Investigate persistent failures.
   Each poll attempts at most 20 queued PRs in arrival order. Failed
   reads move to the back. A transient error during a pending read stops
   the batch. Discovery can enqueue more PRs for subsequent polls.

A `wait-ci` result with `inspectChecks: true` asks the PR author to inspect
a stopped check and decide whether to rerun it. For `inspect-evidence`,
review all pages of reviews, inline comments and checks in GitHub. The
runner has no complete decision for that head. These results are advisory
snapshots. Never use them as merge credentials.

### Recheck waiting PRs without holding a runner

Set `"timers": true` in the private inbox policy above. Run the same
non-overlapping command every 30 seconds on the operator host, outside
Actions. Keep the SQLite file between invocations. Without this option
the original discovery schedule is unchanged.

Each installation and repository gets its own deadlines. A webhook can
wake a PR early. Multiple events for one PR in a batch cost one evaluation.
Every 15 minutes discovery also looks for new drafts and changed heads.
A scheduled read checks live eligibility again. Closed and untracked PRs
lose their timers. A changed head or reason starts a new observation period.

| Observation                              | Next read without an event |
| ---------------------------------------- | -------------------------- |
| GitHub still calculating mergeability    | 30 seconds                 |
| Missing or ambiguous check               | 5 minutes                  |
| Pending CI                               | 10 minutes                 |
| Required reviewer                        | 15 minutes                 |
| Owner decision, stopped check or handoff | 1 hour                     |
| Transient PR read failure                | 1, 2, 5, then 15 minutes   |
| Other unavailable PR evidence            | 15 minutes                 |

The runner honors GitHub read rate limits across the repository. The
Cloudflare Durable Object mirrors deadlines up to two hours away and
queues a hint at expiry. It stores the PR number and due time until
delivery or cancellation. The alarm does no GitHub work. The next
operator poll consumes the hint. Local timers still run if intake is
offline. Stop polling to pause observation. A pending hint may still
arrive after disabling timers.

Read `actor`, `reason`, `since`, `due` (Unix milliseconds), and `attempt`
on each timed decision. Route `escalate: true` to the operator. It flags
the same blocker observed for at least 30 minutes on a subsequent read
and slows frequent retries to 15 minutes. Owner waits and ready handoffs
do not escalate. Check runner availability for queued jobs and workflow
filters or publisher identity for missing checks. Inspect stopped checks
before rerunning. Treat optional reviews as advisory and follow the
[reviewer availability rules](../CONTRIBUTING.md#reviewer-availability).
No timer approves, repairs, retries a write, or merges a PR.

### Opt in to draft repairs from a trusted runner

The CLI remains read-only on GitHub. An embedded runner can pass an
`InboxRepair` as the seventh argument to `syncPulls`. Use a persistent
private SQLite database. Supply the same installation and repository in
the approval policy, one to three rounds and an optional numeric Actions
workflow ID. CI repair requires `repairBaseline`, Actions read access
and a failed required GitHub Actions check from that workflow. Review
repair requires a current change request from a configured bot reviewer.

The runner's `authorize` callback must check the original publication
receipt, current issue eligibility, budget and policy against the exact
branch and head. Throw on missing or stale evidence. Its `execute` callback
must pass the supplied options, including authorization, into `draft`
with a scoped credential and trusted verifier. Revoke credentials after use.
Never delegate either callback to the model.

For CI, the runner matches the configured workflow against all failed
required Actions checks. It selects the latest attempt for one matching suite
and confirms it against the live run. Multiple matching suites, conflicting run IDs
or an incomplete listing return `ambiguous` and require inspection.

A repair result of `skipped` means no eligible execution. `executed`
means the executor returned. Refresh the PR for the new head. The runner
records the attempt before execution, so even an interrupted push leaves
that head `held` on replay. An executor exception returns `unavailable`
with `repair: "uncertain"` and the attempted head. Inspect the branch and reconcile the receipt
manually after an uncertain write. Remove the hook to stop new repairs.
