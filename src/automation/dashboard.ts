import { timingSafeEqual } from "node:crypto";
import type { Queue } from "./queue.ts";

function htmlText(value: unknown) {
  return String(value).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

export function dashboard(q: Queue, secret: string, authorization?: string) {
  if (secret.length < 32 || !authorization) return;
  const expected = Buffer.from(`Basic ${Buffer.from(`operator:${secret}`).toString("base64")}`);
  const actual = Buffer.from(authorization);
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return;
  const jobs = q.db
    .prepare(
      "SELECT id,kind,status,attempt,created,CASE WHEN kind='draft' AND status='running' THEN json_extract(payload,'$.stage') END AS stage FROM work WHERE tenant=? ORDER BY created DESC LIMIT 50",
    )
    .all(q.p.tenant);
  const health = q.health();
  const rows = jobs.map((j) =>
    [new Date(Number(j.created)).toISOString(), j.kind, j.stage ?? j.status, j.attempt, j.id]
      .map((v) => `<td>${htmlText(v)}</td>`)
      .join(""),
  );
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><meta http-equiv="refresh" content="30">
 <title>HexyBot · ${htmlText(q.p.repo)}</title>
 <style>body{font:16px system-ui;color:#19293c;background:#f7f7f5;margin:5vw}table{width:100%;border-collapse:collapse;background:white}td,th{padding:.8rem;text-align:left;border-bottom:1px solid #ddd}td:last-child{font:13px monospace}div{overflow:auto}small{color:#566377}meter{width:12rem}</style>
 <small>HexyBot / Operations</small><h1>${htmlText(q.p.repo)}</h1>
 <p>${health.paused ? "Paused" : health.alert ? "Needs attention" : "Active"} · ${health.failed} failed · ${health.overdue} overdue · ${health.expired} expired · ${health.stale} stale</p>
 <p><meter value="${q.cost()}" max="${q.p.maxCalls}"></meter> ${q.cost()} of ${q.p.maxCalls} model calls reserved today (UTC)</p>
 <h2>Recent work</h2><div><table><thead><tr><th>Created (UTC)</th><th>Task</th><th>Status</th><th>Attempt</th><th>Job ID</th></tr></thead><tbody>${rows.map((row) => `<tr>${row}</tr>`).join("")}</tbody></table></div>
 <p><small>Latest 50 jobs · Refreshes every 30 seconds</small></p></html>`;
}
