import { createHash } from "node:crypto";
import { appName } from "../app-identity.ts";
import { type Icon, icon, mark } from "./console-art.ts";
import { adminStyle } from "./console-style.ts";
import { type decisions, inbox } from "./inbox.ts";

export { adminStyle, icon };

export function htmlText(value: unknown) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

export const pagePolicy =
  "default-src 'none'; img-src data:; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'";
export function head(title: string, refresh?: number) {
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">${refresh ? `<meta http-equiv="refresh" content="${refresh}">` : ""}<title>${htmlText(title)} · ${appName}</title><style>${adminStyle}</style>`;
}

// No credentials or repository content are interpolated into the script. Without it
// the same links jump to the corresponding sections of a single document.
export const menuScript = `
const toggle = document.querySelector(".nav-toggle");
if (toggle) {
  toggle.hidden = false;
  toggle.addEventListener("click", () => {
    toggle.setAttribute("aria-expanded", String(toggle.getAttribute("aria-expanded") !== "true"));
  });
  document.getElementById("sections").addEventListener("click", () => toggle.setAttribute("aria-expanded","false"));
}
`;
const browse = `${menuScript}
const refresh = document.querySelector("[data-refresh]");
if (refresh) {
  refresh.hidden = false;
  refresh.addEventListener("click", () => location.reload());
}
const views = Array.from(document.querySelectorAll("main > .view"));
function navigate() {
  if (location.hash === "#main" && views.some(v=>v.hidden)) return;
  const job = document.getElementById(location.hash.slice(1))?.closest(".job");
  const view = job?.closest(".view") || views.find(v => "#" + v.id === location.hash) || views[0];
  if (!view) return;
  for (const v of views) v.hidden = v !== view;
  for (const link of document.querySelectorAll(".nav a[data-view]")) {
    if (link.dataset.view === view.id) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  }
  if (job) {
    for (const field of view.querySelectorAll(".tools input, .tools select")) field.value = "";
    view.querySelector(".tools")?.dispatchEvent(new Event("input"));
    job.open = true;
    job.querySelector("summary").focus();
    job.scrollIntoView({block:"center"});
    return;
  }
  if (location.hash) view.focus({preventScroll:true});
  window.scrollTo(0,0);
}

for (const tools of document.querySelectorAll(".tools")) {
  const field = tools.querySelector("input");
  const menu = tools.querySelector("select");
  const list = tools.nextElementSibling;
  const entries = Array.from(list.children);
  const feedback = tools.querySelector("output");
  function filter() {
    let shown = 0;
    const query = field.value.toLowerCase().trim();
    for (const entry of entries) {
      entry.hidden = !entry.dataset.search.toLowerCase().includes(query)
        || Boolean(menu?.value && entry.dataset.status !== menu.value);
      if (!entry.hidden) shown++;
    }
    feedback.textContent = shown ? shown + " of " + entries.length : "No matches";
    list.hidden = !shown;
  }
  tools.addEventListener("input", filter);
  tools.hidden = false;
  filter();
}
navigate();
window.addEventListener("hashchange",navigate);
`;
export const browsePolicy =
  pagePolicy + `; script-src 'sha256-${createHash("sha256").update(browse).digest("base64")}'`;
export const browseScript = `<script>${browse}</script>`;
export function search(label: string, placeholder: string, states: string[] = []) {
  return `<div class="tools" hidden><label class="search">${icon("search")}<input type="search" autocomplete="off" aria-label="${label}" placeholder="${placeholder}"></label>
 ${states.length ? `<select aria-label="Filter by status"><option value="">All statuses</option>${states.map((s) => `<option value="${htmlText(s)}">${htmlText(s)}</option>`).join("")}</select>` : ""}<output class="muted"></output></div>`;
}

export function topBar(github: boolean, local = false) {
  return `<a class="skip" href="#main">Skip to content</a><header class="top">
  <a class="brand" href="/operator"><img alt="" src="${mark}">${appName}</a>
  <span class="quiet-link descriptor">${icon("server")}${local ? "Local setup" : "Self-hosted"}</span>
  <a class="quiet-link" rel="noreferrer" href="https://github.com/hexybot/hexybot/blob/main/docs/gateway.md">${icon("book")}Docs</a>
  ${github ? `<form method="post" action="/operator/logout"><button aria-label="Sign out of GitHub session">${icon("sign-out")}Sign out</button></form>` : ""}</header>`;
}
export function localNav() {
  return `${topBar(false, true)}<nav class="row group" id="main" aria-label="Local setup">
 <a class="secondary" href="/operator">${icon("home")}Setup</a>
 <a class="quiet-link" href="/operator/codex">${icon("plug")}Models</a>
 <a class="quiet-link" href="/operator/codex#proxies">Proxies</a></nav>`;
}

export function navigation(
  root: string,
  options: {
    models: boolean;
    checks: boolean;
    extensions: boolean;
    waiting?: number;
    current?: "models" | "checks";
  },
) {
  const { models, checks, extensions, waiting, current } = options;
  const page = (id: string, name: string, symbol: Icon, badge = "") => {
    const href = current ? root + (id === "overview" ? "" : "#" + id) : "#" + id;
    return `<a href="${href}" data-view="${id}">${icon(symbol)}${name}${badge ? `<span class="count">${badge}</span>` : ""}</a>`;
  };
  return `<button class="nav-toggle secondary" hidden aria-controls="sections" aria-expanded="false">${icon("stack")}Menu</button>
 <nav class="nav" id="sections" aria-label="Repository">
 ${root === "/operator" ? "" : `<a class="switch" href="/operator">${icon("arrow-switch")}Switch repository</a>`}
 <small>Workspace</small>${page("overview", "Overview", "home")}${page("inbox", "Owner inbox", "inbox", waiting === undefined ? "" : waiting > 50 ? "50+" : String(waiting))}
 ${page("jobs", "Jobs", "stack")}${page("usage", "Usage", "graph")}
 <small>Settings</small>${page("configuration", "Configuration", "gear")}
 ${models ? `<a href="${root}/codex" data-panel="models"${current === "models" ? ' aria-current="page"' : ""}>${icon("plug")}Models</a><a href="${root}/codex#proxies" data-panel="proxies">${icon("server")}Proxies</a>` : ""}
 ${checks ? `<a href="${root}/checks"${current === "checks" ? ' aria-current="page"' : ""}>${icon("workflow")}Actions checks</a>` : ""}
 ${extensions ? page("extensions", "Knowledge", "book") : ""}</nav>`;
}

export function repositoryList(
  list: {
    repoId: number;
    repo: string;
    enabled: boolean;
    mode: string;
    paused: boolean;
    calls: number;
    maxCalls: number;
  }[],
  missing?: { repoId: number; repo: string; installation: number }[],
  waiting: ReturnType<typeof decisions> = [],
) {
  const counts = new Map<string, number>();
  for (const { repo } of waiting) counts.set(repo, (counts.get(repo) ?? 0) + 1);
  const rows = list
    .map(({ repoId, repo, enabled, mode, paused, calls, maxCalls }) => {
      const n = counts.get(repo) ?? 0;
      return `<a class="item repository" href="/operator/r/${repoId}" data-search="${htmlText(repo)}">${icon("repo")}<b>${htmlText(repo)}</b>
 ${n ? `<span class="tag warn">${n > 50 ? "50+" : n} waiting</span>` : ""}
 <small>${calls} / ${maxCalls} calls today</small>
 <span class="tag ${!enabled || paused ? "neutral" : ""}">${!enabled ? "Policy disabled" : paused ? "Paused" : htmlText(mode)}</span>${icon("chevron-right")}</a>`;
    })
    .join("");
  return `${head("Repositories")}${topBar(true)}
 <main id="main"><div class="between"><h1>Repositories <span class="count">${list.length}</span></h1><a class="secondary" href="/operator?discover=1#setup">${icon("search")}${missing ? "Recheck" : "Find unconfigured repositories"}</a></div>
 <p>Showing gateway repositories you administer on GitHub. Call limits reset at midnight UTC.</p>
 ${rows ? search("Search repositories", "Search repositories") : ""}
 <div class="sheet">${rows || '<p class="empty">No accessible repositories found. Check your GitHub App installation and ask the host operator to confirm your repository policy.</p>'}</div>
 ${inbox(waiting)}
 <section id="setup"><h2>Gateway onboarding</h2><p>Discovery checks App access without enrolling repositories. Projects using GitHub Actions alone can stay off the gateway.</p>
 ${missing ? `<h3>${missing.length} without a gateway policy</h3><p>Only active repositories in installations with an accessible dashboard are included.</p><div class="cards">${missing.map((item) => `<article class="box"><b>${htmlText(item.repo)}</b><p>Repository ID ${item.repoId} · Installation ID ${item.installation}</p>Run in a trusted checkout<pre>npm run setup -- ${htmlText(item.repo)}</pre>Choose App gateway. Ask the host operator to review and install the downloaded policy.</article>`).join("")}</div>` : ""}
 </section></main>${browseScript}</html>`;
}
