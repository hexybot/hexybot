import { createHmac, timingSafeEqual } from "node:crypto";
import { instructionOverride, riskyText, unsafeChar, unsafeGuidance } from "../core.ts";
import { requireValue as ok, positiveId } from "../github/rest.ts";
import { adminNav, adminStyle } from "./admin-ui.ts";
import { decisions, inbox } from "./inbox.ts";
import { draftCalibration } from "./model-routing.ts";
import type { Queue } from "./queue.ts";

function htmlText(value: unknown) {
  return String(value).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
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
    `<div><table><thead><tr>${headers.map((s) => `<th>${s}</th>`).join("")}</tr></thead><tbody>${data.map((row) => `<tr>${row.map((s) => `<td>${htmlText(s)}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`;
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
   outcomes.length
     ? `<h3>Routing outcomes · 7 days</h3><p>Jobs can involve several models. Completion measures workflow status, not correctness.</p>${table(
         ["Task", "Model", "Jobs", "Completed", "First attempt", "USD per completion"],
         outcomes.map((r) => [r.kind, r.model, r.jobs, r.done, r.first, usd(r.unit)]),
       )}`
     : ""
 }
 ${calibration.length ? `<h3>Draft verification · current policy</h3><p>Up to 30 checked candidates per model. Fewer than five use the 0.80 prior.</p>${table(["Model", "Checked", "Passed", "Smoothed pass rate"], calibration)}` : ""}
 ${rows.length ? table(["Model", "Smoothed ms", "Requests", "Tokens", "Plan remaining", "Balance", "Unavailable until"], rows) : ""}
 ${
   calls.length
     ? table(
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
  const button = (name: string) => `<button name="action" value="${name}">${name}</button>`;
  const controls = (j: Record<string, unknown>) => {
    const id = String(j.id);
    if (
      !/^[a-f0-9]{32}$/.test(id) ||
      !["waiting", "running", "queued", "failed", "held"].includes(String(j.status))
    )
      return "";
    const redirect =
      j.kind === "draft" && ["queued", "running"].includes(String(j.status))
        ? form(
            `<input required maxlength="600" name="instruction" aria-label="Revised task">${button("redirect")}`,
            id,
          )
        : "";
    return form(button("cancel") + (j.status === "failed" ? button("retry") : ""), id) + redirect;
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
      `SELECT w.id,w.kind,w.status,w.attempt,w.created,f.message AS failure,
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
        WHERE w.tenant=? ORDER BY w.created DESC LIMIT 50`,
    )
    .all(q.p.tenant);
  const health = q.health();
  const notices = settings.admin ? q.notices() : [];
  const routes = Object.entries(q.p.routes).flatMap(([task, profile]) => {
    if (!profile || (task === "draft" && q.p.mode === "triage")) return [];
    const window = q.p.routing?.windows[profile.profile];
    const fallbacks = q.p.routing?.fallbacks[profile.profile]?.map((f) => f.profile).join(" → ");
    return [
      `<tr>${[task, profile.profile, profile.provider, profile.model, window ? `${window.start}–${window.end} ${window.zone}` : "Any time", fallbacks || "None"].map((v) => `<td>${htmlText(v)}</td>`).join("")}</tr>`,
    ];
  });
  const used = q.cost();
  const status = health.paused
    ? "Paused"
    : !q.p.enabled
      ? "Disabled"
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
  const rows = jobs.map((j) => {
    const status = j.status === "waiting" ? "Waiting for an owner" : (j.stage ?? j.status);
    const failure = j.failure ? `<p>${htmlText(j.failure)}</p>` : "";
    return (
      `<td>${htmlText(new Date(Number(j.created)).toISOString())}</td><td>${htmlText(j.kind)}</td><td>${htmlText(status)}${failure}</td>` +
      `<td><details><summary>Job details</summary>Attempt ${htmlText(j.attempt)} · ${htmlText(j.id)}<br>${handoff(q.p.repo, j)}${htmlText(trace(j.timeline))}${j.draftOutcome ? `<pre>${htmlText(j.draftOutcome)}</pre>` : ""}</details></td>` +
      (settings.admin ? `<td>${controls(j)}</td>` : "")
    );
  });
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width">${settings.admin ? "" : '<meta http-equiv="refresh" content="30">'}
 <title>HexyBot · ${htmlText(q.p.repo)}</title>
 <style>${adminStyle}div{overflow:auto}td form{display:flex;align-items:center;gap:.3rem}td button{font-size:.9rem}td input{min-width:10rem}td details{min-width:9rem}</style>
 ${adminNav(false, false, !!settings.admin && !!settings.codex, root)}
 <span class="tag${status === "Active" ? "" : " warn"}">${status}</span> <small>App gateway · ${htmlText(q.p.mode)}</small>
 <h1>${htmlText(q.p.repo)}</h1>
 <div class="cards">
 <div class="box"><small>Calls today · UTC</small><b class="metric">${used} / ${q.p.maxCalls}</b><meter value="${used}" max="${q.p.maxCalls}"></meter><br><small>${Math.max(0, q.p.maxCalls - used)} remaining after reservations</small></div>
 <div class="box"><small>Queue health</small><b class="metric">${health.failed} failed</b>${health.overdue} overdue · ${health.expired} expired · ${health.stale} stale</div>
 <div class="box"><small>Repository policy</small><b class="metric">${q.p.owners.length} owner${q.p.owners.length === 1 ? "" : "s"}</b>Public intake ${q.p.publicIntake ? "on" : "off"} · ${q.p.maxAttempts} attempts</div></div>
 ${inbox(decisions(q))}
 <section id="configuration"><h2>Configuration</h2>
 <div class="box"><h3>Model routing</h3><p>From installation ${q.p.installation} · repository ${q.p.repoId}. Edit the host policy and restart to change routes.</p>
 <div class="scroll"><table><thead><tr><th>Task</th><th>Profile</th><th>Provider</th><th>Model</th><th>Hours</th><th>Fallbacks</th></tr></thead><tbody>${routes.join("")}</tbody></table></div>
 ${settings.admin && settings.codex ? `<p><a class="primary" href="${root}/codex">Manage model connections</a> <a href="${root}/codex#proxies">Provider proxies</a></p>` : ""}
 ${settings.admin ? `${authorization === githubAdmin ? `<p><a href="${root}/checks">Check GitHub Actions setup →</a></p>` : ""}<details><summary>GitHub Actions setup</summary><p>GitHub Actions runs separately from this gateway. Use <a href="https://github.com/${q.p.repo}/settings/environments">protected environments</a> for sensitive jobs. Check <a href="https://github.com/${q.p.repo}/settings/secrets/actions">repository secrets</a> before sharing organization credentials. Private repositories on GitHub Free require their own secrets.</p></details>` : ""}
 </div></section>
 ${settings.admin && settings.extensions ? settings.extensions.html(form, root) : ""}
 <h2 id="usage">Last seven days · UTC</h2>
 ${usage.length ? "" : "<p>No model calls reserved in the last seven days.</p>"}
 ${usage.map((day) => `<p>${htmlText(day.day)} · ${day.used} calls <meter value="${day.used}" max="${q.p.maxCalls}"></meter> ${settings.price ? `Estimated USD ${((Number(day.used) * settings.price) / 1000000).toFixed(6)}` : ""}</p>`).join("")}
 ${tokens.length ? `<h2>Reported model usage · seven days</h2><p>Token estimates are separate from the flat call estimate.</p><div><table><thead><tr><th>Provider / model</th><th>Input</th><th>Output</th><th>Priced responses</th><th>Estimated USD</th></tr></thead><tbody>${tokens.map((t) => `<tr><td>${htmlText(t.model)}</td><td>${t.input}</td><td>${t.output}</td><td>${t.priced} of ${t.calls}</td><td>${t.priced ? Number(t.estimate).toFixed(6) : "No rate"}</td></tr>`).join("")}</tbody></table></div>` : ""}
 ${modelActivity(q)}
 ${notices.length ? `<details class="box"><summary>GitHub notices (${notices.length})</summary><p>Latest deliveries in UTC. Check GitHub for the current state.</p><ul>${notices.map((n) => `<li>${htmlText(new Date(Number(n.received)).toISOString())} · ${htmlText(n.event)}${n.subject ? ` #${htmlText(n.subject)}` : ""} · ${htmlText(n.action)}</li>`).join("")}</ul></details>` : ""}
 <h2 id="jobs">Recent work</h2><div><table><thead><tr><th>Created (UTC)</th><th>Task</th><th>Status</th><th>Job and stages (UTC)</th>${settings.admin ? "<th>Controls</th>" : ""}</tr></thead><tbody>${rows.map((row) => `<tr>${row}</tr>`).join("") || '<tr><td colspan="5">No jobs yet. New webhook deliveries will appear here.</td></tr>'}</tbody></table></div>
 <p><small>Latest 50 jobs${settings.admin ? " · Refresh before submitting if the form has expired" : " · Refreshes every 30 seconds"}</small></p>
 ${settings.admin && !health.paused ? '<details class="box"><summary>Queue controls</summary><p>Pause processing for this repository. Resume from the trusted host.</p>' + form(button("pause")) + "</details>" : ""}
 ${authorization === githubAdmin ? '<form method="post" action="/operator/logout"><button>Sign out of GitHub session</button></form>' : ""}</html>`;
}
