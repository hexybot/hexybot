import { createHmac, timingSafeEqual } from "node:crypto";
import { appSlug } from "../app-identity.ts";
import { instructionOverride, riskyText, unsafeChar, unsafeGuidance } from "../core.ts";
import { requireValue as ok, positiveId } from "../github/rest.ts";
import { scenes } from "../job-art.ts";
import { browseScript, head, htmlText, icon, navigation, search, topBar } from "./admin-ui.ts";
import { mark } from "./console-art.ts";
import { decisions, inbox } from "./inbox.ts";
import { draftCalibration } from "./model-routing.ts";
import type { Queue } from "./queue.ts";

function jobActivity(kind: unknown, stage: unknown) {
  const scene =
    kind === "draft" && typeof stage === "string" && Object.hasOwn(scenes, stage)
      ? scenes[stage as keyof typeof scenes]
      : kind === "draft" || kind === "security-update"
        ? "build"
        : kind === "notify" || kind === "comment"
          ? "deliver"
          : kind === "decision"
            ? "check"
            : "plan";
  const symbol = {
    build: "stack",
    check: "search",
    plan: "inbox",
    branch: "graph",
    deliver: "workflow",
  } as const;
  return `<span aria-hidden="true" class="activity ${scene}" data-activity="${scene}"><img width="25" height="25" alt="" src="${mark}">${icon(symbol[scene])}</span>`;
}

export const githubAdmin = Symbol("verified GitHub repository admin");
type Authorization = string | typeof githubAdmin;
export function authenticated(secret: string, authorization?: Authorization) {
  if (authorization === githubAdmin) return true;
  if (secret.length < 32 || !authorization) return;
  const expected = Buffer.from(`Basic ${Buffer.from(`operator:${secret}`).toString("base64")}`);
  const actual = Buffer.from(authorization);
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return;
  return true;
}
function nonce(q: Queue, secret: string, minute = Math.floor(Date.now() / 60000)) {
  return createHmac("sha256", secret)
    .update(JSON.stringify([q.p.tenant, q.p.revision, minute]))
    .digest("hex");
}
export function authorizeForm(
  q: Queue,
  secret: string,
  authorization: Authorization | undefined,
  form: URLSearchParams,
) {
  ok(authenticated(secret, authorization));
  const token = form.get("token");
  ok(token === nonce(q, secret) || token === nonce(q, secret, Math.floor(Date.now() / 60000) - 1));
}
export function operator(
  q: Queue,
  secret: string,
  authorization: Authorization | undefined,
  form: URLSearchParams,
) {
  authorizeForm(q, secret, authorization, form);
  const id = form.get("id") ?? "",
    action = form.get("action");
  if (action === "pause") return q.stop();
  ok(/^[a-f0-9]{32}$/.test(id) && q.get(id)?.revision === q.p.revision);
  if (action === "cancel") return q.cancel(id);
  if (action === "retry") return q.retry(id);
  const instruction = form.get("instruction")?.trim();
  ok(
    action === "redirect" &&
      instruction &&
      instruction.length <= 600 &&
      !instruction.includes("@") &&
      !unsafeGuidance(instruction) &&
      !unsafeChar.test(instruction) &&
      !riskyText.test(instruction) &&
      !instructionOverride(instruction),
  );
  q.redirect(id, instruction);
}
function modelActivity(q: Queue) {
  const now = Date.now();
  const registry = Object.entries(q.p.routing?.cards ?? {});
  const limits = q.db
    .prepare("SELECT model,hints FROM capacity WHERE tenant=? ORDER BY warning DESC LIMIT 50")
    .all(q.p.tenant);
  const calls = q.db
    .prepare(
      "SELECT id,kind,model,profile,at,input,output,micros,fallback,result FROM inference WHERE tenant=? ORDER BY at DESC,rowid DESC LIMIT 30",
    )
    .all(q.p.tenant);
  const reliability = q.db
    .prepare(`SELECT kind,model,count(*) calls,sum(result='refused') refused,
 sum(result='filtered') filtered,sum(result='truncated') truncated,sum(result='invalid-json') invalidjson,sum(result='transport') transport,sum(result='timeout') timeout,sum(result='permission') denied,sum(result='unclassified') unknowns,
 sum(fallback) backups,sum(fallback AND result IN ('ok','verified','regression')) answered
 FROM inference WHERE tenant=? AND at>=? AND result<>'pending'
 GROUP BY kind,model ORDER BY max(at) DESC LIMIT 50`)
    .all(q.p.tenant, now - 7 * 86400000);
  const outcomes = q.db
    .prepare(`WITH jobs AS (
    SELECT i.kind,i.model,i.id,w.status,w.attempt,
    sum(i.micros) cost,count(*)=count(i.micros) priced,max(i.at) recent
    FROM inference i JOIN work w USING(tenant,id)
    WHERE i.tenant=? AND i.at>=? AND w.status IN ('done','failed')
    GROUP BY i.kind,i.model,i.id,w.status,w.attempt
  ) SELECT kind,model,count(*) jobs,sum(status='done') done,
    sum(status='done' AND attempt=1) first,
    CASE WHEN min(priced)=1 THEN sum(cost)*1.0/nullif(sum(status='done'),0) END unit
    FROM jobs GROUP BY kind,model ORDER BY max(recent) DESC LIMIT 50`)
    .all(q.p.tenant, now - 7 * 86400000);
  const calibration = q.p.routing?.learn
    ? q.db
        .prepare(`SELECT DISTINCT i.model FROM inference i JOIN work w USING(tenant,id)
  WHERE i.tenant=? AND w.revision=? AND i.kind='draft' AND i.result IN ('verified','regression') LIMIT 50`)
        .all(q.p.tenant, q.p.revision)
        .map((row) => {
          const { samples, passed, quality } = draftCalibration(q, String(row.model));
          return [row.model, samples, passed, quality.toFixed(2)];
        })
    : [];
  const usd = (n: unknown) => (n == null ? "unknown" : (Number(n) / 1e6).toFixed(6));
  const date = (n: number) => new Date(n).toISOString();
  const spend = q.spending();
  const budget = (["day", "month"] as const).map((k) => {
    const cap = q.p.routing?.[k];
    return `${k} $${usd(spend[k])}${cap === undefined ? "" : ` / $${usd(cap)}`}`;
  });
  const rows = limits.map((row) => {
    const h = JSON.parse(String(row.hints));
    const remaining = (unit: string) =>
      h[`${unit}Until`] > now ? `${h[unit]} until ${date(h[`${unit}Until`])}` : "unknown";
    const blocked = Math.max(h.exhausted, h.blocked);
    return [
      row.model,
      h.latencyMs ?? "unknown",
      remaining("requests"),
      remaining("tokens"),
      ["primary", "secondary"]
        .filter((k) => h[`${k}Until`] > now)
        .map((k) => `${k} ${h[k]}% until ${date(h[`${k}Until`])}`)
        .join(" · ") || "—",
      h.credits && h.observed + 300000 > now
        ? `${h.credits} credits`
        : h.balance && h.checked + 300000 > now
          ? h.balance
          : "unknown",
      blocked > now ? date(blocked) : "—",
    ];
  });
  const table = (headers: string[], data: unknown[][]) =>
    `<div class="scroll"><table><thead><tr>${headers.map((s) => `<th>${s}</th>`).join("")}</tr></thead><tbody>${data.map((row) => `<tr>${row.map((s) => `<td>${htmlText(s)}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`;
  return `<h2>Model capacity · UTC</h2><p>Estimated USD including reservations · ${budget.join(" · ")}. Unpriced calls excluded.</p>
 ${
   registry.length
     ? `<h3>Configured routing profiles</h3>${table(
         ["Profile", "Role", "Tasks", "Byte cap", "Cost weight", "Expected ms", "Quality"],
         registry.map(([name, c]) => [
           name,
           c.role ?? "general",
           c.tasks?.join(", ") ?? "all",
           c.maxBytes ?? "none",
           c.cost ?? "unknown",
           c.latencyMs ?? "unknown",
           c.quality ?? "default",
         ]),
       )}`
     : ""
 }
 ${
   reliability.length
     ? `<h3>Provider responses · 7 days</h3>${table(
         [
           "Task",
           "Model",
           "Calls",
           "Refused",
           "Filtered",
           "Truncated",
           "Invalid JSON",
           "Transport",
           "Timeout",
           "Access denied",
           "Unclassified",
           "Fallback responses / attempts",
         ],
         reliability.map((r) => [
           r.kind,
           r.model,
           r.calls,
           r.refused,
           r.filtered,
           r.truncated,
           r.invalidjson,
           r.transport,
           r.timeout,
           r.denied,
           r.unknowns,
           `${r.answered} / ${r.backups}`,
         ]),
       )}`
     : ""
 }
 ${
   outcomes.length
     ? `<h3>Routing outcomes · 7 days</h3><p>Jobs can involve several models. Completion measures workflow status, not correctness.</p>${table(
         ["Task", "Model", "Jobs", "Completed", "First attempt", "USD per completion"],
         outcomes.map((r) => [r.kind, r.model, r.jobs, r.done, r.first, usd(r.unit)]),
       )}`
     : ""
 }
 ${calibration.length ? `<h3>Draft verification · current policy</h3><p>Up to 30 checked candidates per model. Fewer than five use the 0.80 prior.</p>${table(["Model", "Checked", "Passed", "Smoothed pass rate"], calibration)}` : ""}
 ${rows.length ? "<h3>Provider limits</h3>" + table(["Model", "Smoothed ms", "Requests", "Tokens", "Plan remaining", "Balance", "Unavailable until"], rows) : ""}
 ${
   calls.length
     ? "<h3>Recent calls</h3>" +
       table(
         ["Time", "Task", "Profile", "Model", "Outcome", "Input", "Output", "Est. USD", "Job ID"],
         calls.map((c) => [
           date(Number(c.at)),
           c.kind,
           c.profile,
           c.model,
           `${c.fallback ? "Fallback · " : ""}${c.result}`,
           c.input ?? "—",
           c.output ?? "—",
           usd(c.micros),
           c.id,
         ]),
       )
     : ""
 }`;
}

function handoff(repo: string, job: Record<string, unknown>) {
  if (!positiveId(job.number) || !["triage", "draft"].includes(String(job.kind))) return "";
  if (job.kind === "triage" && job.status !== "waiting") return "";
  const issue = `https://github.com/${htmlText(repo)}/issues/${job.number}`;
  const approval =
    job.kind === "draft" && positiveId(job.approvalComment)
      ? `<a href="${issue}#issuecomment-${job.approvalComment}">Owner approval</a>`
      : "";
  const prefix = `https://github.com/${repo}/pull/`;
  const pull =
    typeof job.url === "string" && job.url.startsWith(prefix) ? job.url.slice(prefix.length) : "";
  const href = /^[1-9][0-9]*$/.test(pull)
    ? `https://github.com/${htmlText(repo)}/pull/${pull}`
    : "";
  const revision = (value: unknown) =>
    typeof value === "string" && /^[a-f0-9]{40}$|^[a-f0-9]{64}$/.test(value) ? value : "";
  const facts = [
    ["Approved base", revision(job.base)],
    ["Verified tree", revision(job.tree)],
    ["Published head", revision(job.publishedHead)],
  ].flatMap(([label, value]) => (value ? [`${label} <code>${value}</code>`] : []));
  const next =
    job.status === "waiting"
      ? "Review proposal on GitHub"
      : href
        ? "Check the current PR head, reviews and required CI"
        : job.status === "held"
          ? "Cancel this held draft"
          : job.status === "failed" && job.publishing
            ? "Inspect the GitHub branch and PR before retrying"
            : job.status === "failed"
              ? "Inspect the failure and check remaining attempts"
              : job.waitingGate
                ? "Wait for the configured prerequisite"
                : job.status === "done"
                  ? "Open the issue for the publication record"
                  : "Check the current draft status";
  return [
    `<a href="${issue}">Issue #${job.number}</a>`,
    approval,
    href
      ? `<a href="${href}">Draft PR #${pull}</a> · <a href="${href}/checks">Live checks</a>`
      : "",
    ...facts,
    `<strong>Next step</strong> · ${next}`,
  ]
    .filter(Boolean)
    .map((line) => `<p>${line}</p>`)
    .join("");
}

export function dashboard(
  q: Queue,
  secret: string,
  authorization?: Authorization,
  settings: {
    extensions?: import("./extensions.ts").ExtensionPanel;
    admin?: boolean;
    price?: number;
    codex?: boolean;
    root?: string;
  } = {},
) {
  if (!authenticated(secret, authorization)) return;
  const root = settings.root ?? "/operator";
  const form = (buttons: string, id = "") =>
    `<form method="post" action="${root}"><input type="hidden" name="token" value="${nonce(q, secret)}"><input type="hidden" name="id" value="${id}">${buttons}</form>`;
  const health = q.health();
  const button = (name: string, label: string, danger = false) =>
    `<button class="${danger ? "danger" : ""}" name="action" value="${name}">${label}</button>`;
  const controls = (j: Record<string, unknown>) => {
    const id = String(j.id);
    if (
      !settings.admin ||
      j.revision !== q.p.revision ||
      !/^[a-f0-9]{32}$/.test(id) ||
      !["waiting", "running", "queued", "failed", "held"].includes(String(j.status))
    )
      return "";
    const retry =
      j.status === "failed"
        ? Number(j.attempt) < q.p.maxAttempts
          ? form(button("retry", "Retry job"), id)
          : "<p>Attempt limit reached.</p>"
        : "";
    const redirect =
      j.kind === "draft" &&
      !health.paused &&
      !j.publishing &&
      j.actor &&
      ["queued", "running"].includes(String(j.status))
        ? `<details class="group"><summary>Redirect draft</summary><p>This cancels the draft and starts fresh triage. The new scope needs owner approval.</p>
      ${form('<label>Revised task<input required maxlength="600" name="instruction" autocomplete="off"></label>' + button("redirect", "Start fresh triage"), id)}</details>`
        : "";
    return `${retry}${redirect}<details><summary>Cancel job</summary><p>Stop further work on this job. Existing GitHub changes will remain.</p>${form(button("cancel", "Confirm cancellation", true), id)}</details>`;
  };
  const usage = q.db
    .prepare(
      "SELECT day,used FROM reservations WHERE tenant=? AND bucket='model' AND day>=date('now','-6 days') ORDER BY day DESC",
    )
    .all(q.p.tenant);
  const tokens = q.db
    .prepare(
      "SELECT model,sum(input) AS input,sum(output) AS output,sum(calls) AS calls,sum(priced) AS priced,sum(estimate) AS estimate FROM usage WHERE tenant=? AND day>=date('now','-6 days') GROUP BY model ORDER BY calls DESC LIMIT 50",
    )
    .all(q.p.tenant);
  const jobs = q.db
    .prepare(
      `SELECT w.id,w.kind,w.status,w.attempt,w.created,w.revision,r.recoveredAt,f.message AS failure,
        json_type(w.payload,'$.actor')='object' AS actor,
        json_extract(w.payload,'$.number') AS number,
        json_extract(w.payload,'$.actor.comment') AS approvalComment,
        json_extract(w.payload,'$.base') AS base,
        coalesce(json_extract(w.payload,'$.draftOutcome.publication.tree'), json_extract(w.payload,'$.tree')) AS tree,
        json_extract(w.payload,'$.url') AS url,
        json_extract(w.payload,'$.draftOutcome.publication.head') AS publishedHead,
        json_extract(w.payload,'$.waitingGate') AS waitingGate,
        exists (SELECT 1 FROM checkpoints p WHERE p.tenant=w.tenant AND p.id=w.id AND p.publishing=1) AS publishing,
        CASE WHEN w.kind='draft' THEN json_extract(w.payload,'$.timeline') END AS timeline,
        CASE WHEN w.kind='draft' THEN json_extract(w.payload,'$.draftOutcome') END AS draftOutcome,
        CASE WHEN w.kind='draft' AND w.status='running' THEN json_extract(w.payload,'$.stage') END AS stage
        FROM work w LEFT JOIN work_failures f ON w.status='failed' AND f.tenant=w.tenant AND f.id=w.id
        LEFT JOIN work_recovery r ON r.tenant=w.tenant AND r.id=w.id
        WHERE w.tenant=? ORDER BY w.created DESC,w.rowid DESC LIMIT 50`,
    )
    .all(q.p.tenant);

  const notices = settings.admin ? q.notices() : [];
  const routes = Object.entries(q.p.routes).flatMap(([task, profile]) => {
    if (!profile || (task === "draft" && q.p.mode === "triage")) return [];
    const window = q.p.routing?.windows[profile.profile];
    const fallbacks = q.p.routing?.fallbacks[profile.profile]?.map((f) => f.profile).join(" → ");
    return [
      `<tr>${[task, profile.profile, profile.provider, profile.model, window ? `${window.start}–${window.end} ${window.zone}` : "Any time", fallbacks || "None"].map((v) => `<td>${htmlText(v)}</td>`).join("")}</tr>`,
    ];
  });
  const budget = q.budget();
  const used = budget.calls;
  const flatRate = (settings.price ?? 0) / 1000000;
  const status = !q.p.enabled
    ? "Disabled"
    : health.paused
      ? "Paused"
      : health.alert
        ? "Needs attention"
        : "Active";
  const trace = (raw: unknown) => {
    if (typeof raw !== "string") return "";
    return JSON.parse(raw)
      .map(
        (step: { stage: string; at: number; attempt: number }) =>
          `#${step.attempt} ${new Date(step.at).toISOString().slice(11, 19)} ${step.stage}`,
      )
      .join(" → ");
  };
  const waiting = decisions(q);
  const models = !!settings.admin && !!settings.codex;
  const checks = !!settings.admin && authorization === githubAdmin;
  const extensions = settings.admin && settings.extensions;
  const current = q.p;
  const link = `https://github.com/${current.repo}`;
  const queueStatus = `<span class="tag dot ${status === "Active" ? "" : "warn"}">${status}</span>`;
  const snapshot = new Date();
  const days = Array.from({ length: 7 }, (_, i) => {
    const day = new Date(snapshot.getTime() - (6 - i) * 86400000).toISOString().slice(0, 10);
    return { day, used: Number(usage.find((u) => u.day === day)?.used ?? 0) };
  });
  const peak = Math.max(1, ...days.map((d) => d.used));
  const week = days.reduce((total, d) => total + d.used, 0);
  const chart = `<div class="bars">${days.map((d) => `<div title="${d.day} · ${d.used} calls"><b>${d.used}</b><div aria-hidden="true" class="bar${d.used ? "" : " zero"}" style="height:${Math.round((64 * d.used) / peak)}px"></div><time datetime="${d.day}">${d.day.slice(5).replace("-", "/")}</time></div>`).join("")}</div>`;
  const rows = jobs.map((j) => {
    const prior = j.revision !== current.revision;
    const kind = htmlText(j.kind);
    const task = kind + (positiveId(j.number) ? " #" + j.number : "");
    const color =
      j.status === "failed"
        ? "bad"
        : j.status === "waiting" || j.status === "held"
          ? "warn"
          : j.status === "done"
            ? ""
            : "neutral";
    const badge = `<span class="tag dot ${color}">${htmlText(j.status === "waiting" ? "Waiting for an owner" : (j.stage ?? j.status))}</span>`;
    const date = new Date(Number(j.created)).toISOString();
    const time = `<time datetime="${date}" title="${date}">${date.slice(0, 16).replace("T", " ")} UTC</time>`;
    const key = htmlText(j.id);
    const glyph = j.status === "running" && !prior ? jobActivity(j.kind, j.stage) : icon("pulse");
    const line = `${glyph}<b class="task">${task}</b>${badge}${time}${icon("chevron-right")}`;
    const message = j.failure ? `<div class="failure">${htmlText(j.failure)}</div>` : "";
    const summary = `<details class="job" id="job-${key}" data-status="${htmlText(j.status)}" data-search="${task} ${key} ${htmlText(j.stage ?? "")}"><summary>${line}</summary>${message}
    <div class="job-body"><p>Attempt ${htmlText(j.attempt)} · <code>${key}</code></p>
    ${j.recoveredAt ? `<p>Requeued after interruption at ${new Date(Number(j.recoveredAt)).toISOString()}</p>` : ""}
    ${prior ? '<p class="tag warn">Previous policy</p>' : handoff(current.repo, j)}
    ${j.timeline ? `<p>${htmlText(trace(j.timeline))}</p>` : ""}
    ${j.draftOutcome ? `<pre>${htmlText(j.draftOutcome)}</pre>` : ""}
    ${controls(j)}</div></details>`;
    return { summary, preview: `<a class="item recent" href="#job-${key}">${line}</a>` };
  });
  const emptyJobs = '<p class="empty">No jobs yet. New webhook deliveries will appear here.</p>';
  const facts = (rows: [string, unknown][]) =>
    `<dl>${rows.map(([k, v]) => `<div class="fact"><dt>${k}</dt><dd>${htmlText(v)}</dd></div>`).join("")}</dl>`;
  const checklist = `<div class="box group"><h2>Gateway checklist</h2>
    <ol>
    <li><b>Policy loaded</b> · <a href="#configuration">Check the mode, routes and limits</a> before sending a task.</li>
    <li><b>Verify model access</b> · ${models ? `Open <a href="${root}/codex">Models</a> and use Test connection for a supported login or agent. Each test uses one call. ` : ""}Check API keys on the host. A configured route alone does not verify access.</li>
    <li><b>Check delivery</b> · ${!current.enabled || health.paused ? "Resolve the queue status before testing." : current.githubIssues === false ? "GitHub issue intake is off. Check the configured work source on the host." : current.mode === "triage" ? `Ask a policy owner to comment <code>@${appSlug} triage</code> on a <a href="${link}/issues">synthetic issue</a>. This uses model quota and may post a reply. Refresh to see the job.` : "Test in triage mode on a disposable repository before allowing code writes."}</li>
    </ol></div>`;
  const activity = `<div class="sheet">${
    rows
      .slice(0, 5)
      .map((r) => r.preview)
      .join("") || emptyJobs
  }</div>`;
  const issues = waiting.length > 50 ? "50+" : waiting.length;
  const next = waiting[0];
  const healthNote = !current.enabled
    ? "This policy is disabled. Enable it on the host and restart the gateway to process jobs."
    : health.paused
      ? "Processing is paused. Resume the queue from the trusted host after checking the policy."
      : health.budgetExhausted
        ? "Daily call limit reached. Reservations reset at midnight UTC."
        : health.alert
          ? "Check failed and delayed work, provider limits and spending."
          : "";
  return `${head(current.repo, settings.admin ? undefined : 30)}${topBar(authorization === githubAdmin)}
  <div class="layout">${navigation(root, { waiting: waiting.length, models, checks, extensions: !!extensions })}
  <main id="main" tabindex="-1">
  <div class="between"><span class="eyebrow">${settings.admin ? "Administrator" : "Read-only"} · ${htmlText(current.mode)} mode</span>
  <div class="row"><button class="quiet-link" type="button" data-refresh hidden>Refresh</button><a class="quiet-link" rel="noreferrer" href="${link}">GitHub ${icon("link-external")}</a></div></div>
  <div class="row"><h1>${htmlText(current.repo)}</h1>${queueStatus}</div>
  <section class="view" tabindex="-1" id="overview" aria-label="Overview">
  ${healthNote ? `<p class="box">${icon("alert")} ${healthNote}</p>` : ""}
  <div class="cards metrics">
  <a class="choice" href="#inbox"><span class="row">${icon("inbox")}Owner inbox</span><span class="metric">${issues}</span><small>${next ? `${next.action} · #${next.number}` : "No decisions waiting"}</small></a>
  <a class="choice" href="#jobs"><span class="row">${icon("stack")}Queue health</span><span class="metric">${health.failed} failed</span><small>${health.overdue} overdue · ${health.expired} expired · ${health.stale} stale</small></a>
  <a class="choice" href="#usage"><span class="row">${icon("graph")}Calls today · UTC</span><span class="metric">${used} / ${current.maxCalls}</span><small>${Math.max(0, current.maxCalls - used)} remaining after reservations</small></a>
  </div>
  ${
    rows.length
      ? `<div class="between group"><h2>Recent work</h2><a class="quiet-link" href="#jobs">All jobs ${icon("chevron-right")}</a></div>
  ${activity}`
      : checklist
  }
  <div class="cards group"><div class="box"><div class="between"><h2>Model calls</h2><a href="#usage">Usage</a></div><small>${week} reserved over seven days · UTC</small>${chart}</div>
  <div class="box"><div class="between"><h2>Repository policy</h2><a href="#configuration">Configuration</a></div>
  ${facts([
    ["Owners", current.owners.length],
    ["Public intake", current.publicIntake ? "On" : "Off"],
    ["Max attempts", current.maxAttempts],
  ])}</div></div>
  ${notices.length ? `<details class="box"><summary>GitHub notices (${notices.length})</summary><p>Latest deliveries in UTC. Check GitHub for the current state.</p><ul>${notices.map((n) => `<li>${htmlText(new Date(Number(n.received)).toISOString())} · ${htmlText(n.event)}${n.subject ? ` #${htmlText(n.subject)}` : ""} · ${htmlText(n.action)}</li>`).join("")}</ul></details>` : ""}
  </section>
  ${inbox(waiting, true)}
  <section class="view" tabindex="-1" id="jobs"><h2>Jobs</h2><p>Latest 50 jobs by creation time in UTC. Open a job for its stages, handoff and available actions.</p>
  ${rows.length ? search("Search jobs", "Search by task, issue or job ID", [...new Set(jobs.map((j) => String(j.status)))].sort()) : ""}
  <div class="sheet">${rows.map((r) => r.summary).join("") || emptyJobs}</div>
  ${settings.admin && !health.paused ? `<details class="box group"><summary>Queue controls</summary><p>Pause processing for this repository. In-flight requests may finish. Resume from the trusted host.</p>${form(button("pause", "Pause queue", true))}</details>` : ""}
  ${health.paused && current.enabled ? `<p class="group">Resume from the trusted host with <code>admin resume</code> after checking the policy.</p>` : ""}
  </section>
  <section class="view" tabindex="-1" id="configuration"><h2>Configuration</h2>
  <p>Policy settings are read from the gateway host. Edit the trusted policy there and restart to apply changes.</p>
  <div class="cards"><div class="box"><h3>Repository</h3>${facts([
    ["Installation ID", current.installation],
    ["Repository ID", current.repoId],
    ["Policy", current.enabled ? "Enabled" : "Disabled"],
    ["Mode", current.mode],
    ["Owners", current.owners.length],
    ["Notifications", current.notify],
  ])}</div>
  <div class="box"><h3>Intake and limits</h3>${facts([
    ["GitHub issues", current.githubIssues === false ? "Off" : "On"],
    ["Public intake", current.publicIntake ? "On" : "Off"],
    ["Daily calls", current.maxCalls],
    ["Daily intake per reporter", current.perReporter],
    ["Max attempts", current.maxAttempts],
    ["Draft revisions", current.revisions ?? 0],
  ])}</div></div>
  <h2>Model routing</h2>
  <div class="scroll"><table><thead><tr><th>Task</th><th>Profile</th><th>Provider</th><th>Model</th><th>Hours</th><th>Fallbacks</th></tr></thead><tbody>${routes.join("")}</tbody></table></div>
  ${models ? `<div class="row group"><a class="primary" href="${root}/codex">Manage model connections</a><a href="${root}/codex#proxies">Provider proxies</a></div>` : ""}
  ${settings.admin ? `<h2>GitHub Actions setup</h2><p>GitHub Actions runs separately. Check <a href="${link}/settings/environments">protected environments</a> and <a href="${link}/settings/secrets/actions">repository secrets</a> before sharing organization credentials.</p>${checks ? `<a class="secondary" href="${root}/checks">Check GitHub Actions setup</a>` : ""}` : ""}
  </section>
  ${extensions ? extensions.html(form, root) : ""}
  <section class="view" tabindex="-1" id="usage"><h2>Usage</h2>
  <p>Last seven days · UTC. Daily counts include reservations and failed attempts.</p>
  <div class="cards"><div class="box"><h3>Daily model calls</h3>${chart}</div><div class="box"><h3>Gateway limits · UTC</h3>${facts(
    [
      ["Calls today", used + " / " + current.maxCalls],
      ["Write attempts today", budget.writes + " / " + current.tracking.writesPerDay],
      ["Tracking reads this hour", budget.trackingReads + " / " + current.tracking.readsPerHour],
    ],
  )}</div></div>
  ${usage.length ? "" : "<p>No model calls reserved in the last seven days.</p>"}
  ${usage.length && flatRate ? `<details class="box group"><summary>Daily cost estimates · USD ${(week * flatRate).toFixed(6)} over seven days</summary><p>Based on the configured flat price per call, including reservations.</p>${facts(usage.map((d) => [String(d.day), "USD " + (Number(d.used) * flatRate).toFixed(6)]))}</details>` : ""}
  ${tokens.length ? `<h2>Reported model usage · seven days</h2><p>Token estimates are separate from the flat call estimate.</p><div class="scroll"><table><thead><tr><th>Provider / model</th><th>Input</th><th>Output</th><th>Priced responses</th><th>Estimated USD</th></tr></thead><tbody>${tokens.map((t) => `<tr><td>${htmlText(t.model)}</td><td>${t.input}</td><td>${t.output}</td><td>${t.priced} of ${t.calls}</td><td>${t.priced ? Number(t.estimate).toFixed(6) : "No rate"}</td></tr>`).join("")}</tbody></table></div>` : ""}
  ${modelActivity(q)}</section>
  <p class="group"><small>Updated ${snapshot.toISOString().slice(11, 19)} UTC · ${settings.admin ? "Refresh before submitting if the form has expired" : "Refreshes every 30 seconds"}</small></p>
  </main></div>${browseScript}</html>`;
}
