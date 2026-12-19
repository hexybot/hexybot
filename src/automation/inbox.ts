import { positiveId } from "../github/rest.ts";
import type { Queue } from "./queue.ts";

// Link to the original decision. Dashboard access grants no issue authority.
export function decisions(q: Queue) {
  const rows = q.db
    .prepare(`SELECT created,json_extract(payload,'$.number') AS issue,
 json_extract(payload,'$.recommendation') AS reason FROM work
 WHERE tenant=? AND revision=? AND status='waiting' AND kind='triage'
 ORDER BY created,id LIMIT 51`)
    .all(q.p.tenant, q.p.revision);
  return rows.flatMap((r) => {
    if (!positiveId(r.issue)) return [];
    const action =
      r.reason === "clarify"
        ? "Answer a question"
        : r.reason === "accept"
          ? "Review draft scope"
          : "Review recommendation";
    return [{ repo: q.p.repo, number: r.issue, created: Number(r.created), action }];
  });
}
export function inbox(items: ReturnType<typeof decisions>, view = false) {
  const sorted = items.sort((a, b) => a.created - b.created).slice(0, 50);
  return `<section id="inbox"${view ? ' class="view" tabindex="-1"' : ""}><h2>Owner inbox</h2>${
    sorted.length
      ? `<p>${items.length > 50 ? "Showing the oldest 50. " : ""}Open the issue to check the current request and respond as an authorized owner.</p>
 <div class="scroll"><table><thead><tr><th>Waiting since (UTC)</th><th>Issue</th><th>Next step</th></tr></thead>
 <tbody>${sorted.map((item) => `<tr><td>${new Date(item.created).toISOString().slice(0, 16).replace("T", " ")}</td><td><a rel="noreferrer" href="https://github.com/${item.repo}/issues/${item.number}">${item.repo} #${item.number}</a></td><td>${item.action}</td></tr>`).join("")}</tbody></table></div>`
      : "<p>No owner decisions waiting under the current policy.</p>"
  }</section>`;
}
