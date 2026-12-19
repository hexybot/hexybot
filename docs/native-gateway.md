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

For an isolated pilot, configure a dedicated `HEXYBOT_WEBHOOK_SECRET` and set
`HEXYBOT_ROUTES` to a JSON array of approved installation IDs, repository IDs
and repository names. Use synthetic IDs while testing.

```json
[{ "installation": 123, "repoId": 456, "repo": "example/test" }]
```

`GET /healthz` reports Worker liveness. `POST /github` verifies the GitHub
signature against the bounded request body. It only records opened, edited
and reopened GitHub issues on an approved repository. A Durable Object per
installation and repository stores the issue number, action, receipt time
and body digest. It stores no raw webhook body. Identical approved
deliveries return 204 after the first 202. Invalid signatures return 401.
Old receipts are removed on the next write after their seven-day retention
window. There is no public receipt read endpoint.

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
