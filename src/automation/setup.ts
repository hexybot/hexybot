import { object, requireValue as ok, positiveId } from "../github/rest.ts";
import { adminNav, adminStyle } from "./admin-ui.ts";
import { policy } from "./policy.ts";

const repoPattern = /^[a-z0-9][a-z0-9-]*\/[a-z0-9_-][a-z0-9._-]*$/i;
export function discoverRepository(repo: string, read: (path: string) => unknown) {
  if (!repoPattern.test(repo)) throw Error("Invalid repository");
  const info = object(read(`repos/${repo}`));
  const repoId = info.id,
    ownerId = object(info.owner).id,
    user = object(read("user")).id;
  ok(
    positiveId(repoId) &&
      positiveId(ownerId) &&
      positiveId(user) &&
      String(info.full_name).toLowerCase() === repo.toLowerCase(),
  );
  return { repo, repoId, ownerId, user, private: info.private === true };
}
function repository(form: URLSearchParams) {
  const repo = form.get("repo") ?? "",
    repoId = Number(form.get("repoId")),
    provider = form.get("provider");
  ok(
    repoPattern.test(repo) &&
      positiveId(repoId) &&
      (provider === "openai" || provider === "command-code"),
  );
  return { repo, repoId, provider };
}
export function starterPolicy(form: URLSearchParams) {
  const start = form.get("start"),
    end = form.get("end"),
    zone = form.get("zone");
  const config = {
    ...repository(form),
    ...(start || end ? { routing: { windows: { default: { start, end, zone } } } } : {}),
    enabled: false,
    installation: Number(form.get("installation")),
    owners: [Number(form.get("user"))],
    mode: "triage",
    publicIntake: false,
    maxCalls: Number(form.get("maxCalls")),
    perReporter: 2,
    maxAttempts: 2,
    notify: "none",
  };
  policy(config);
  return config;
}
const docs = "https://github.com/hexybot/hexybot/blob/main/docs";
function result(form: URLSearchParams, gateway: boolean) {
  const { repo, repoId, provider } = repository(form);
  const settings = `https://github.com/${repo}/settings`;
  if (gateway) {
    const config = starterPolicy(form);
    return `<h2>Starter policy for ${repo}</h2><div class="box"><span class="tag">Validated · disabled</span>
 <p>Public intake and drafting are off. Review the policy before enabling it.</p>
 <pre>${JSON.stringify(config, null, 2)}</pre><a class="primary" href="/operator/policy.json?${new URLSearchParams(form).toString().replaceAll("&", "&amp;")}">Download policy.json</a>
 <h3>Start the gateway</h3><ol><li>Keep the policy outside the checkout. Set HEXYBOT_APP_ID, HEXYBOT_PRIVATE_KEY, HEXYBOT_WEBHOOK_SECRET, HEXYBOT_STATE_SECRET and ${provider === "openai" ? "OPENAI_API_KEY" : "CMD_API_KEY"} on the host. Use separate random webhook and state secrets of at least 32 characters.</li>
 <li>Follow <a href="${docs}/gateway.md">GitHub sign-in and webhook setup</a>. Point the App at your HTTPS gateway’s <code>/github</code> endpoint.</li>
 <li>Check the policy with the first command. Set enabled to true only after review, then run the second command.</li></ol>
 <pre>node dist/cli.js admin config /srv/hexy/policy.json /srv/hexy/tasks.sqlite
node dist/cli.js gateway /srv/hexy/policy.json /srv/hexy/tasks.sqlite</pre></div>`;
  }
  const ownerId = Number(form.get("ownerId"));
  ok(positiveId(ownerId));
  return `<h2>Review setup for ${repo}</h2><div class="box"><ol><li>Run the installer in the target repository using your trusted CLI. Review the pinned workflow before merging.</li></ol><pre>node "$HEXYBOT" init --github --dry-run
node "$HEXYBOT" init --github</pre>
 <ol start="2"><li>Set these <a href="${settings}/variables/actions">Actions variables</a>. Merge the ID pair into an existing list if needed.</li></ol>
 <pre>HEXYBOT_REPOSITORIES = ["${ownerId}/${repoId}"]
HEXYBOT_PROVIDER = ${provider}</pre>
 <ol start="3"><li>Restrict <a href="${settings}/environments">hexybot-prepare, hexybot-reason and hexybot-publish</a> to the protected default branch. Put a limited <code>HEXYBOT_MODEL_KEY</code> in hexybot-reason. Private repositories on GitHub Free lack organization secrets and protected environments. Use the App gateway for isolation or upgrade before following this protected workflow. Repository secrets are visible to a broader set of workflows.</li>
 <li>For human PRs, configure the <a href="${docs}/review.md#protect-review-credentials">organization review grant and read token</a> in prepare and publish. Merge the inspected workflow and comment <code>/hexybot review</code> on a same-repository test PR.</li></ol><a class="primary" href="https://github.com/${repo}/actions">Check workflow runs ↗</a></div>`;
}
export function setupPage(form: URLSearchParams, found?: ReturnType<typeof discoverRepository>) {
  const target = form.get("target") ?? "local",
    gateway = target === "gateway";
  let content = "";
  if (form.has("repo")) {
    try {
      content = result(form, gateway);
    } catch {
      content =
        '<p role="alert">Check the owner/repository name, numeric IDs, hours, time zone and call limit. No settings were applied. <a href="/operator?target=' +
        (gateway ? "gateway" : "actions") +
        '">Try again</a></p>';
    }
  }
  const numeric = (label: string, name: "installation" | "user" | "ownerId" | "repoId") =>
    `<label>${label}<input name="${name}" value="${name === "installation" ? "" : (found?.[name] ?? "")}" type="number" min="1" required></label>`;
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Setup · HexyBot</title><style>${adminStyle}</style>
 ${adminNav(true, false)}<span class="tag">Local setup · 30-minute session</span><h1>Where will HexyBot run?</h1>
 <div class="cards">${[
   ["local", "On this computer", "Review staged changes and try a model."],
   ["actions", "GitHub Actions", "Review pull requests without a server."],
   ["gateway", "App gateway", "Run a persistent queue with admin controls."],
 ]
   .map(
     ([id, name, desc]) =>
       `<a class="choice" href="/operator?target=${id}"${target === id ? ' aria-current="step"' : ""}><b>${name}</b>${desc}</a>`,
   )
   .join("")}</div>
 ${
   target === "local"
     ? `<h2>Try a review</h2><div class="box"><h3>1. Check staged changes offline</h3><p>Build from the HexyBot checkout, then switch to your project with a staged change.</p><pre>npm run build
export HEXYBOT="$PWD/dist/cli.js"</pre><pre>node "$HEXYBOT" review --staged --dry-run
node "$HEXYBOT" analyze --staged</pre>
 <h3>2. Connect a model when you’re ready</h3><p>Sign-in persists after setup closes. Connection tests use one call each. Only send code you’re authorized to share.</p><a class="primary" href="/operator/codex">Manage model connections →</a></div>`
     : content ||
       `<h2>${gateway ? "Create a gateway policy" : "Prepare a review workflow"}</h2>
 <div class="box">${found ? `<p>Loaded ${found.private ? "a private repository" : "a repository"} from GitHub CLI. Check the IDs before continuing.${found.private ? " GitHub Free limits private repositories to repository-level Actions secrets." : ""}</p>` : `<p>Enter IDs, never tokens. Find the repository and account IDs with GitHub CLI.</p><pre>gh api repos/OWNER/REPO --jq '{repoId: .id, ownerId: .owner.id}'${gateway ? "\ngh api user --jq .id" : ""}</pre>`}
 ${gateway ? '<p><a href="https://github.com/settings/apps/new">Register a GitHub App</a> with metadata and contents read, issues write, and issue and issue comment events. Install it on the selected repository. The installation ID is in the installation settings URL.</p>' : ""}
 <form method="get" action="/operator"><input type="hidden" name="target" value="${gateway ? "gateway" : "actions"}"><div class="cards"><label>Repository<input name="repo" value="${found?.repo ?? ""}" required placeholder="owner/repository" maxlength="150"></label>${numeric("Repository ID", "repoId")}${gateway ? `${numeric("App installation ID", "installation") + numeric("Your GitHub user ID", "user")}<label>Daily call limit<input type="number" min="1" max="1000" name="maxCalls" value="10" required></label>` : numeric("Repository owner ID", "ownerId")}
 <label>Model provider<select name="provider"><option value="command-code">Command Code</option><option value="openai">OpenAI</option></select></label></div>
 ${gateway ? `<details><summary>Optional usage hours</summary><p>Leave both times blank to allow calls anytime. Overnight windows are supported.</p><div class="cards"><label>Start<input name="start" type="time"></label><label>End<input name="end" type="time"></label><label>Time zone<input name="zone" value="UTC" placeholder="Asia/Hong_Kong"></label></div></details>` : ""}
 <button>Generate ${gateway ? "starter policy" : "setup instructions"} →</button></form></div>`
 }
 <p><small>Close the server with Ctrl+C when you finish. Setup never pushes code or changes GitHub settings.</small></p></html>`;
}
