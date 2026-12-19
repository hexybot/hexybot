# Deploy HexyBot in your company accounts

Start with one disposable GitHub repository. Your company owns the GitHub App,
repository policies, model accounts and running services. Pin an upstream
release or commit and keep deployment configuration in a private company
repository. A source fork is useful if you need to change the application.
Keep infrastructure and workflow configuration separate so routine upgrades
can follow upstream.

## Pick a runtime

| Runtime                                | Use it for                                           | Where it runs                                            |
| -------------------------------------- | ---------------------------------------------------- | -------------------------------------------------------- |
| [GitHub Actions](handoff.md)           | Review or turn an approved issue into a tested draft | Company GitHub repository and its verification runners   |
| [Cloudflare Worker](native-gateway.md) | Receive signed issues and dispatch approved Actions  | Company Cloudflare account with a Durable Object binding |
| [Node gateway](gateway.md)             | Persistent queues, issue conversations and dashboard | Company VM or container with a private persistent volume |

The Worker is an optional entry point for the Actions path. Use the Node
gateway for the browser dashboard and persistent task queues. Enable one
dispatch path for the pilot repository so duplicate deliveries across
separate services cannot start competing runs.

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
