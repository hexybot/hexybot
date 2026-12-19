# Cloudflare-native gateway

The native intake pilot runs on Workers and SQLite-backed Durable Objects.
It uses no Docker image or persistent filesystem. It is the first part of a
proposed native gateway. The existing Node gateway and Cloud preview remain
available during evaluation.

## Try signed intake

Use a separate Worker and synthetic data. The configuration does not include
secrets or repository routes.

```sh
wrangler deploy --config deploy/native-intake.wrangler.jsonc --dry-run
```

From the same account, deploy the dedicated pilot Worker and enter a unique
webhook secret of at least 32 characters at the secret prompt. At the second
prompt, paste the synthetic repository route as compact JSON.

```sh
wrangler deploy --config deploy/native-intake.wrangler.jsonc
wrangler secret put HEXYBOT_WEBHOOK_SECRET --config deploy/native-intake.wrangler.jsonc
wrangler secret put HEXYBOT_ROUTES --config deploy/native-intake.wrangler.jsonc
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

Workers can orchestrate draft verification. The current verifier runs
operator-approved shell commands in an isolated Docker sandbox with outbound
network disabled. A container-free gateway needs a separate supported
execution boundary before verified drafts can go live. The intake pilot
does not run commands, infer, or publish.

Keep the preview Worker and its D1 data available until the replacement has
verified GitHub sign-in, repository access and signed webhook delivery.
Keep execution disabled during storage migration and make cutover reversible.
