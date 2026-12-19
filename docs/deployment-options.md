# Choose how to run HexyBot

HexyBot's public source includes the CLI, GitHub Actions workflows, GitHub
App gateway and dashboard. Choose an installation that fits how you want
to run and maintain it.

| Installation                                                      | What you can do                                                                                                                                                      | What you operate                                                                            |
| ----------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| [Local CLI](review.md#build-once)                                 | Preview and analyze staged changes offline. Review with your model or ACP agent. Run maintenance reports.                                                            | Local checkout, optional model and integration credentials                                  |
| [GitHub Actions](handoff.md)                                      | Review PRs, triage issues, approve tested drafts and track checks and reviews through handoff.                                                                       | Pinned workflows, protected GitHub settings, credentials and isolated verification          |
| [Self-hosted GitHub App gateway](gateway.md)                      | Run persistent conversations, owner approvals, retries, repository dashboards, scoped integrations and linked work. The separate Actions workflows remain available. | App, credentials, private storage, webhook and dashboard hosting, and isolated verification |
| [HexyBot Cloud preview](https://hexybot.savage-apps.workers.dev/) | Sign in with GitHub, select repositories and try test checkout. Job execution and paid access are outside the public preview.                                        | Use the preview in your browser                                                             |

The [optional webhook relay](self-hosting.md#optional-github-app-relay) wakes
a GitHub Actions workflow. The [tracker worker](sources.md) automates
external intake independently of the gateway. Use [separate instances](gateway.md#run-gateways-for-multiple-organizations)
for multiple organizations on your own infrastructure. Consult the
[pilot gates](readiness.md) before enabling real work.

## Engineering feature parity

Every engineering capability offered by HexyBot Cloud must also be available
from the public project with operator-supplied infrastructure and credentials.
The two deployments share the engineering engine. Publish a public
configuration path and test it without the private Cloud service before
shipping a new managed engineering feature. Features can require different
runtimes. For example, ongoing issue conversations use the public gateway,
while the approved issue-to-draft workflow can run entirely in GitHub Actions.

The private HexyBot Cloud service handles managed operations including
customer onboarding, billing, access grants, provisioning and centralized
account administration. Self-hosted instances use their own GitHub App,
repository policies, model accounts and storage. Their operation needs no
HexyBot Cloud account or subscription.

The [HexyBot Community License](licensing.md) governs use and distribution of
the public source.
