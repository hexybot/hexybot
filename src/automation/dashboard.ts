import { createHmac, timingSafeEqual } from "node:crypto";
import { instructionOverride, riskyText, unsafeChar, unsafeGuidance } from "../core.ts";
import { requireValue as ok } from "../github/rest.ts";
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
export function operator(
  q: Queue,
  secret: string,
  authorization: Authorization | undefined,
  form: URLSearchParams,
) {
  ok(authenticated(secret, authorization));
  const token = form.get("token"),
    id = form.get("id") ?? "",
    action = form.get("action");
  ok(token === nonce(q, secret) || token === nonce(q, secret, Math.floor(Date.now() / 60000) - 1));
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
  const limits = q.db
    .prepare("SELECT model,hints FROM capacity WHERE tenant=? ORDER BY warning DESC LIMIT 50")
    .all(q.p.tenant);
  const calls = q.db
    .prepare(
      "SELECT id,kind,model,profile,at,input,output,micros,fallback,result FROM inference WHERE tenant=? ORDER BY at DESC,rowid DESC LIMIT 30",
    )
    .all(q.p.tenant);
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
 ${rows.length ? table(["Model", "Requests", "Tokens", "Plan remaining", "Balance", "Unavailable until"], rows) : ""}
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

export function dashboard(
  q: Queue,
  secret: string,
  authorization?: Authorization,
  settings: { admin?: boolean; price?: number; codex?: boolean } = {},
) {
  if (!authenticated(secret, authorization)) return;
  const form = (buttons: string, id = "") =>
    `<form method="post" action="/operator"><input type="hidden" name="token" value="${nonce(q, secret)}"><input type="hidden" name="id" value="${id}">${buttons}</form>`;
  const button = (name: string) => `<button name="action" value="${name}">${name}</button>`;
  const controls = (j: Record<string, unknown>) => {
    const id = String(j.id);
    if (
      !/^[a-f0-9]{32}$/.test(id) ||
      !["waiting", "running", "queued", "failed"].includes(String(j.status))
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
      "SELECT id,kind,status,attempt,created,CASE WHEN kind='draft' THEN json_extract(payload,'$.timeline') END AS timeline,CASE WHEN kind='draft' AND status='running' THEN json_extract(payload,'$.stage') END AS stage FROM work WHERE tenant=? ORDER BY created DESC LIMIT 50",
    )
    .all(q.p.tenant);
  const health = q.health();
  const trace = (raw: unknown) => {
    if (typeof raw !== "string") return "";
    return JSON.parse(raw)
      .map(
        (step: { stage: string; at: number; attempt: number }) =>
          `#${step.attempt} ${new Date(step.at).toISOString().slice(11, 19)} ${step.stage}`,
      )
      .join(" → ");
  };
  const rows = jobs.map(
    (j) =>
      [
        new Date(Number(j.created)).toISOString(),
        j.kind,
        j.status === "waiting" ? "Waiting for an owner" : (j.stage ?? j.status),
      ]
        .map((v) => `<td>${htmlText(v)}</td>`)
        .join("") +
      `<td><details><summary>Job details</summary>Attempt ${htmlText(j.attempt)} · ${htmlText(j.id)}<br>${htmlText(trace(j.timeline))}</details></td>` +
      (settings.admin ? `<td>${controls(j)}</td>` : ""),
  );
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width">${settings.admin ? "" : '<meta http-equiv="refresh" content="30">'}
 <title>HexyBot · ${htmlText(q.p.repo)}</title>
 <style>body{font:16px system-ui;color:#19293c;background:#f7f7f5;margin:5vw}table{width:100%;border-collapse:collapse;background:white}td,th{padding:.8rem;text-align:left;border-bottom:1px solid #ddd}td:last-child{font:13px monospace}div{overflow:auto}small{color:#566377}meter{width:12rem}</style>
 <small>HexyBot / Operations</small><h1>${htmlText(q.p.repo)}</h1>
 ${authorization === githubAdmin ? '<form method="post" action="/operator/logout"><button>Sign out of GitHub session</button></form>' : ""}
 <p>${health.paused ? "Paused" : health.alert ? "Needs attention" : "Active"} · ${health.failed} failed · ${health.overdue} overdue · ${health.expired} expired · ${health.stale} stale</p>
 <p><meter value="${q.cost()}" max="${q.p.maxCalls}"></meter> ${q.cost()} of ${q.p.maxCalls} model calls reserved today (UTC)</p>
 ${settings.admin && !health.paused ? form(button("pause")) : ""}
 ${settings.admin && settings.codex ? '<p><a href="/operator/codex">Manage model connections</a></p>' : ""}
 <h2>Last seven days · UTC</h2>
 ${usage.map((day) => `<p>${htmlText(day.day)} · ${day.used} calls <meter value="${day.used}" max="${q.p.maxCalls}"></meter> ${settings.price ? `Estimated USD ${((Number(day.used) * settings.price) / 1000000).toFixed(6)}` : ""}</p>`).join("")}
 ${tokens.length ? `<h2>Reported model usage · seven days</h2><p>Token estimates are separate from the flat call estimate.</p><div><table><thead><tr><th>Provider / model</th><th>Input</th><th>Output</th><th>Priced responses</th><th>Estimated USD</th></tr></thead><tbody>${tokens.map((t) => `<tr><td>${htmlText(t.model)}</td><td>${t.input}</td><td>${t.output}</td><td>${t.priced} of ${t.calls}</td><td>${t.priced ? Number(t.estimate).toFixed(6) : "No rate"}</td></tr>`).join("")}</tbody></table></div>` : ""}
 ${modelActivity(q)}
 <h2>Recent work</h2><div><table><thead><tr><th>Created (UTC)</th><th>Task</th><th>Status</th><th>Job and stages (UTC)</th>${settings.admin ? "<th>Controls</th>" : ""}</tr></thead><tbody>${rows.map((row) => `<tr>${row}</tr>`).join("")}</tbody></table></div>
 <p><small>Latest 50 jobs${settings.admin ? " · Refresh before submitting if the form has expired" : " · Refreshes every 30 seconds"}</small></p></html>`;
}
