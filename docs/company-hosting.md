# Deploy HexyBot in your company accounts

Start with one disposable GitHub repository. Your company owns the GitHub App,
repository policies, model accounts and running services. Pin an upstream
release or commit and keep deployment configuration in a private company
repository. A source fork is useful if you need to change the application.
Keep infrastructure and workflow configuration separate so routine upgrades
can follow upstream.

## Pick a runtime

| Runtime                                        | Use it for                                           | Where it runs                                            |
| ---------------------------------------------- | ---------------------------------------------------- | -------------------------------------------------------- |
| [Local operator](#draft-from-one-linear-issue) | Turn one Linear issue into a verified private draft  | An isolated company runner with Docker                   |
| [GitHub Actions](handoff.md)                   | Review or turn an approved issue into a tested draft | Company GitHub repository and its verification runners   |
| [Cloudflare Worker](native-gateway.md)         | Receive signed issues and dispatch approved Actions  | Company Cloudflare account with a Durable Object binding |
| [Node gateway](gateway.md)                     | Persistent queues, issue conversations and dashboard | Company VM or container with a private persistent volume |

The Worker is an optional entry point for the Actions path. Use the Node
gateway for the browser dashboard and persistent task queues. Enable one
dispatch path for the pilot repository so duplicate deliveries across
separate services cannot start competing runs.

## Use your own bot identity

1. In your GitHub organization settings, open **Developer settings → GitHub Apps → New GitHub App**. Choose a unique name and upload the company avatar. Use the HTTPS webhook, callback, events and permissions in the [gateway guide](gateway.md). Restrict installation to your organization for a private deployment.
2. Install on a disposable repository. Copy the slug from the App URL. For example, an App at `github.com/apps/pilot-engineer` uses `HEXYBOT_APP_SLUG=pilot-engineer`. Set this in the trusted Node process environment alongside the App credentials, never in repository content. Restart after changes.
3. With the policy below and App credentials loaded, run `node dist/cli.js inspect app /srv/hexy/policy.json`. Confirm the installation, permissions and events. A custom identity also checks the App ID and slug against GitHub before each installation token request. A mismatch stops the request.
4. Start the gateway in triage mode. Ask an owner to comment `@pilot-engineer triage` on a synthetic issue. Check the author and signed reply instructions. Confirm `@hexybot triage` does not queue a second task. Revoke access and verify work stops before expanding.

One process serves one App. Use separate credentials, storage and processes for other Apps. Omit the variable for the original commands. Stable branch names, labels and replay markers keep their existing names. For Actions, update workflow event filters to match your slug and pass the variable to every phase. The example workflows use the default identity.

## Prepare one installation

1. Have a company GitHub organization owner register and install a dedicated
   App on the disposable repository. Use the permissions in the runtime
   guide you chose. Use distinct credentials for separate installations and
   for execution and publication where the guide calls for them.
2. Copy [the synthetic company example](../examples/company.json) to a
   private directory. Set the real organization, numeric installation,
   maintainer and repository IDs. From the public checkout on macOS or Linux with Node 24, run the following.

   ```sh
   npm ci --ignore-scripts
   node scripts/company.ts /srv/hex/company.json /srv/hex/config
   ```

   The destination must be new. The generator writes disabled triage
   policies under `policies/` and receipt-only Worker routes in
   `worker-routes.json`. It makes no network calls and generates no
   credentials. Run it into a new directory when reviewing changes. On a
   write error, the generator removes its staging files. After a forced
   interruption, remove any leftover `.hexybot-company-*` staging directory
   or use a fresh destination.

3. For the Worker, follow the [Worker pilot](native-gateway.md). Paste the
   single line from `worker-routes.json` at the `HEXYBOT_ROUTES` secret prompt.
   For the Node gateway, follow the [multi-repository gateway setup](gateway.md#host-multiple-repositories-in-one-container).
   The generator makes the policy directory and files private to the
   generating user. On Linux, set the owner of the policy tree to the
   container user's mapped UID before mounting it read-only. For standard
   Docker without user namespace remapping, the image runs as UID 1000.

   ```sh
   sudo chown -R 1000 /srv/hex/config/policies
   ```

   If you run Node directly, give the gateway's service account ownership
   instead. Inject scoped credentials at runtime, configure [dashboard
sign-in](gateway.md#github-sign-in-for-repository-administrators), and
   enable one triage policy after checking its scope.
4. Test one [approved synthetic issue](handoff.md). Confirm the GitHub
   approval, verified draft and current CI and review status. Exercise a
   duplicate event and revoked authorization. Leave merge authority with
   the company maintainers.
5. Record the pinned source, operating owner, costs and rollback path.
   For the Node gateway, rehearse backing up and restoring SQLite before
   enabling additional repositories. To pause work, disable the workflow
   or route and revoke the relevant App access if publication must stop.

Follow the [license guide](licensing.md) when serving a modified version.
A source link can point to a company repository accessible to the users of
that deployment. Publish the source needed to reproduce the version they
use and keep live deployment secrets and state separate.

## Draft from one Linear issue

An enrolled maintainer can preview a single issue and approve it from a
trusted Node 24 checkout. This path needs no incoming webhook, GitHub
workflow, tracker label or status change. Keep automatic intake off for
the same ticket. Start with a synthetic ticket and a disposable private
repository. The operator must check for existing work and serialize runs.

1. Create a company-owned GitHub App. Install it only on the intended
   repository with Contents and Pull requests write access. Disable webhooks
   unless you operate a receiver. A shared App can send events to its
   existing endpoint even when individual API tokens have narrow scopes.
2. Run `npm ci --ignore-scripts` at a reviewed HexyBot revision. Prepare
   the [isolated Docker verifier](drafts.md#patch-and-verification) on a
   dedicated runner. Preload the exact image by digest. The command never
   pulls an image or installs dependencies in the sandbox.
3. Copy [the example](../examples/linear-draft.json) outside the checkout.
   Replace the issue UUID, organization, team, allowed states, GitHub IDs,
   default branch, files, provider, image and check. Set `enabled` to true
   only after review. The [Linear scope](connectors.md#verify-linear-isolation)
   can also restrict the project. Optional `qaEvidence` follows the
   [evidence limits](connectors.md#include-reviewed-qa-evidence).
4. Inject `HEXYBOT_LINEAR_READ` and `HEXYBOT_OPERATOR_TOKEN` at runtime.
   The latter is a GitHub user credential for reading the authenticated user,
   repository, collaborator permission and default branch commit. The user
   must be a listed numeric owner with write or admin access. Run the preview.

   ```sh
   node scripts/linear-draft.ts /srv/hex/linear-draft.json
   ```

5. Check the preview’s `recoveryBranch` for an existing branch and PR.
   With identical ticket revision, base and settings, another enrolled
   maintainer sees the same branch. To resume an interrupted run, inspect
   that branch and use your own fresh approval. Never reuse another
   operator’s approval. If upgrading from an earlier pilot, reconcile old
   branches first because their names depended on the operator.
6. Review the live ticket, evidence, base, model, files and check before
   sharing the title, description, evidence and selected code with the
   provider. For the approved run, also inject `HEXYBOT_APP_ID`,
   `HEXYBOT_APP_PRIVATE_KEY` and `HEXYBOT_DRAFT_MODEL_KEY`. Set
   `APPROVAL` to the reviewed preview digest.

   ```sh
   node scripts/linear-draft.ts /srv/hex/linear-draft.json "$APPROVAL"
   ```

The preview sends no model request and mints no write token. The approved
run uses a repository-scoped App token and attempts to revoke it on exit.
If revocation cannot be confirmed, the command warns on stderr and preserves
the draft result on stdout or the original failure. Check installation access
immediately. A successful draft does not confirm token revocation.
Failure messages identify the stage and known error category without
printing private response text.
It rechecks access, ticket revision and base before publication. A stopped
run can leave a branch or draft. Check GitHub before retrying the same
approval. A changed input needs a new preview. Keep review and merge with
maintainers. Disable the policy for future runs and revoke App access to
stop publication. The command does not write to Linear.

### Large repositories

The default uses the full tree. With `selectedFilesOnly` set to true, the
preview lists `buildPaths`. Only the exact existing editable files and
read-only context files are materialized. The worker still validates the
full Git tree and preserves unselected entries by hash. Directory selectors,
creation and deletion are unavailable in this mode. Use an independent
verifier that works with this subset. Run full repository checks on the
actual draft before merging.

### Replace an installation

Inventory each receiver, scheduled job and repository first. Test the new
App with restricted tokens and signed synthetic deliveries. Pause the old
workers, check for outstanding drafts and archive their databases. Start
fresh databases for the new installation. Reconcile pending work before
enabling writes to avoid replay. Verify the selected repository list, token
scopes, delivery destination and scheduled reads. Then remove the old
installation and confirm it has lost access. Reinstalling an App can assign
a new installation ID. Update the routes and repeat the checks before
resuming. Keep private keys and signing secrets out of infrastructure state.
