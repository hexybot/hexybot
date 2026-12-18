# Run private jobs on your own Kubernetes cluster

[Actions Runner Controller (ARC)](https://docs.github.com/en/actions/concepts/runners/actions-runner-controller) lets your organization supply compute while GitHub manages events, queues, checks and logs. The listener receives a job assignment and ARC starts a short-lived runner pod. GitHub shows the result in the usual Actions tab.

Use this option if you already operate isolated Kubernetes capacity or need a custom toolchain. For a single machine, use the [VPS guide](vps.md). For occasional jobs, start with [GitHub-hosted runners](runners.md). This example works independently of the planned HexyBot Action.

## What the example runs

- One organization scale set, `hexybot-linux`, in a restricted group named `hexybot-private`.
- Zero idle runners and at most two concurrent runners. Each Linux x64 runner requests half a CPU and 1 GiB of memory, with limits of two CPUs and 4 GiB.
- Shell and JavaScript jobs. The runner is non-root, drops Linux capabilities and has no Docker socket, privileged sidecar or mounted Kubernetes API token. Container jobs, service containers and Docker actions need a different pool.

[Self-hosted jobs use no GitHub-hosted runner minutes](https://docs.github.com/en/billing/concepts/product-billing/github-actions). The controller and listener keep running at idle. Your organization pays for nodes, cluster overhead, network traffic and maintenance. Scaling runner pods down frees capacity. Reducing the node bill also requires node autoscaling or releasing the machines. Compare end-to-end cost and queue delay per successful run before expanding.

## Check the templates without a cluster

From the HexyBot checkout, use Node 24 and Helm with access to GitHub Container Registry. These commands download the two versioned charts and render into a temporary directory. They use a placeholder organization and require no GitHub App key or cluster access.

```bash
npm ci --ignore-scripts
export ARC_RENDER_DIR="$(mktemp -d)"
charts=oci://ghcr.io/actions/actions-runner-controller-charts
version=0.15.1

helm template arc "$charts/gha-runner-scale-set-controller" \
  --version "$version" --namespace arc-systems \
  -f examples/arc/controller.yaml > "$ARC_RENDER_DIR/controller.yaml"

helm template hexybot-linux "$charts/gha-runner-scale-set" \
  --version "$version" --namespace arc-runners \
  --set-string githubConfigUrl=https://github.com/example-org \
  -f examples/arc/runners.yaml > "$ARC_RENDER_DIR/runners.yaml"

node --test test/arc.test.ts
unset ARC_RENDER_DIR
```

The extra test checks the rendered namespace, controller identity, pool limits and pod settings. Normal CI tests the files directly without fetching charts. To lint the [manual probe](../examples/runner-check.yml), run `actionlint examples/runner-check.yml`.

## Prepare one private pilot

1. **Restrict access in GitHub.** Create a [runner group](https://docs.github.com/en/actions/how-tos/manage-runners/self-hosted-runners/manage-access) named `hexybot-private`. Grant access only to a selected private pilot repository with trusted writers. Disable public access. Where supported, restrict the group to the approved workflow on its protected main ref. Keep public repositories, including this project, outside the group. A contributor can change a workflow in a pull request.
2. **Isolate the workers.** Use a dedicated CI cluster or isolated worker nodes. Enforce network controls against production services, cloud metadata and the Kubernetes API from runner pods. Allow the GitHub, registry and dependency endpoints your jobs require. The example selects Linux x64 nodes. Add your own CI node label and scheduling rules before using shared infrastructure. Ephemeral pods alone do not isolate hostile code.
3. **Create a dedicated [ARC GitHub App](https://docs.github.com/en/actions/how-tos/manage-runners/use-actions-runner-controller/authenticate-to-the-api)** owned and installed by the organization. Grant read-only repository metadata and read/write organization self-hosted runners. Organization registration requires no repository administration grant. Keep this identity separate from bot publishing credentials.
4. **Prepare the namespaces.** Confirm the intended Kubernetes context. The commands below assume a fresh installation with permission to install ARC's custom resource definitions. If your organization already operates ARC, have its administrator provision the scale set against the existing controller instead.

```bash
kubectl config current-context
kubectl create namespace arc-runners
kubectl create namespace arc-systems
```

Use your secret manager to create a Kubernetes Secret named `hexybot-arc-app` in `arc-runners`. Set `github_app_id` and `github_app_installation_id` as strings and `github_app_private_key` to the multiline PEM. Keep the key out of Git, Helm values, shell history and job environments. Restrict who can read secrets and create pods in this namespace.

## Install and verify

Review the [controller values](../examples/arc/controller.yaml) and [runner values](../examples/arc/runners.yaml). Set `GITHUB_ORG` to your organization's login. Run from the checkout after completing the access and isolation steps.

```bash
charts=oci://ghcr.io/actions/actions-runner-controller-charts
version=0.15.1
org_url="https://github.com/${GITHUB_ORG:?Set GITHUB_ORG to your organization login}"

helm install arc "$charts/gha-runner-scale-set-controller" \
  --version "$version" --namespace arc-systems --wait \
  -f examples/arc/controller.yaml

helm install hexybot-linux "$charts/gha-runner-scale-set" \
  --version "$version" --namespace arc-runners \
  --set-string githubConfigUrl="$org_url" -f examples/arc/runners.yaml

kubectl get autoscalingrunnersets -n arc-runners
kubectl get pods -n arc-systems
```

In a private pilot repository, set the Actions variable `HEXYBOT_CI_RUNNER` to `hexybot-linux`. Copy [runner-check.yml](../examples/runner-check.yml) into `.github/workflows/runner-check.yml` on its protected default branch. Run **Actions → Check private runner → Run workflow** on that branch. It checks Linux, Git, the user ID and the absence of a default Kubernetes token and Docker socket. It requests no token permissions, secrets or checkout.

Watch `kubectl get pods -n arc-runners --watch`. Expect a runner pod for the job, a green check in GitHub and the runner pod disappearing after completion. If the job stays queued, check repository and workflow access, the exact scale-set name, listener logs, cluster capacity and image pulls.

## Route trusted work and roll back

[Use the scale-set name directly](https://docs.github.com/en/actions/how-tos/manage-runners/use-actions-runner-controller/use-arc-in-a-workflow) with `runs-on: hexybot-linux`. In a private copy of [Checks](../.github/workflows/checks.yml), set `HEXYBOT_CI_RUNNER` to `hexybot-linux` for trusted main runs. Allow that workflow in the group before switching. Keep unreviewed PRs, upstream code, generated patches and jobs taking instructions from untrusted issues on isolated disposable infrastructure without private network access.

For a rollback, remove the variable or restore `runs-on: ubuntu-latest` for compatible jobs. Cancel queued runs and dispatch fresh ones. GitHub will not automatically reroute a queued job. Keep private-network jobs paused if a hosted runner cannot safely run them.

Drain jobs before uninstalling. Remove the scale set first, keeping the controller and credential available for cleanup. Remove the controller only if it belongs exclusively to this pilot.

```bash
helm uninstall hexybot-linux --namespace arc-runners
helm uninstall arc --namespace arc-systems
```

Verify removal in GitHub, then retire the dedicated secret and App access. Leave shared namespaces and custom resource definitions intact. For ongoing use, review [ARC releases](https://github.com/actions/actions-runner-controller/releases), refresh the pinned [runner image](https://github.com/actions/runner/releases) regularly and repeat the template check and smoke test before rolling out changes.
