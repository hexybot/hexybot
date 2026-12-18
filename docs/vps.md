# Connect one Linux server

Use a dedicated machine you already own, a bare-metal host or a VPS. GitHub sends jobs to its official runner over an outbound connection. You need no cloud API key, public webhook, Docker or cluster. This sets up GitHub Actions compute. Use the [review Action](review.md) on disposable hosted workers for untrusted changes.

> [!IMPORTANT]
> Use a **private repository with trusted writers and workflows**. A persistent machine can retain files and processes between jobs. Keep public PRs, unreviewed patches and agent-generated code on disposable workers. Never share the runner with production services, deploy keys or other tenants. A runner label selects a machine and grants no protection against a malicious workflow. [GitHub security guidance](https://docs.github.com/en/actions/reference/security/secure-use)

## 1. Pick a server

Have a spare Linux x64 machine? Start there. Otherwise, [create a DigitalOcean Droplet](https://docs.digitalocean.com/products/droplets/how-to/create/) with Ubuntu 24.04 LTS and an SSH key. A similar Ubuntu VPS works the same way. Restrict SSH to your administration network. Allow [outbound HTTPS to GitHub](https://docs.github.com/en/actions/reference/runners/self-hosted-runners) and the package sources your jobs need.

On a fresh Ubuntu machine, run these commands as the administrator. They create a dedicated account without sudo access.

```bash
sudo apt-get update
sudo apt-get install -y ca-certificates curl git tar
sudo adduser --disabled-password --gecos "" hexybot
sudo -iu hexybot
```

## 2. Connect it to GitHub

In the private repository, open **Settings → Actions → Runners → New self-hosted runner**. Select **Linux** and **x64**.

1. As `hexybot`, follow GitHub's [download and checksum commands](https://docs.github.com/en/actions/how-tos/manage-runners/self-hosted-runners/add-runners). Keep the suggested `~/actions-runner` folder.
2. Run GitHub's `./config.sh` command with its temporary registration token. Enter `hexybot-vps` when asked for additional labels. Keep the token out of Git and workflow files.
3. Skip `./run.sh`. Type `exit` to return to the administrator shell and [install the service](https://docs.github.com/en/actions/how-tos/manage-runners/self-hosted-runners/configure-the-application) before sending jobs.

```bash
cd /home/hexybot/actions-runner
sudo ./svc.sh install hexybot
sudo ./svc.sh start
sudo ./svc.sh status
```

Look for **Idle** and the `hexybot-vps` label on the Runners page. One runner accepts one job at a time.

## 3. Send a test job

Under **Settings → Secrets and variables → Actions → Variables**, add `HEXYBOT_CI_RUNNER` with the value `hexybot-vps`. Copy [runner-check.yml](../examples/runner-check.yml) to `.github/workflows/runner-check.yml` on the private repository's default branch. Select **Actions → Check private runner → Run workflow** on that branch.

The manual check requests no token permissions and checks out no code. It verifies Linux x64, a non-root account, Git and the absence of a Docker socket and default Kubernetes token. If skipped, check repository visibility, branch and variable. If queued, compare the label with the runner's status in GitHub.

For a trusted job in your own workflow, select the runner directly.

```yaml
runs-on: hexybot-vps
```

In a private copy of HexyBot's [Checks workflow](../.github/workflows/checks.yml), the variable already routes main pushes and manual main runs. Set it only after reviewing those jobs. PRs in that workflow stay on GitHub-hosted machines. Keep the operating system patched and install any extra tools your jobs require.

**Disconnect.** Remove the variable, restore any hardcoded labels to `ubuntu-latest` where safe, and drain or cancel jobs. Follow [GitHub's removal instructions](https://docs.github.com/en/actions/how-tos/manage-runners/self-hosted-runners/remove-runners). Destroy rented machines you no longer need to stop compute charges.
