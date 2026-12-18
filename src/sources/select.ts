import { requireValue as ok, positiveId } from "../github/rest.ts";
export type Rule = {
  state: string;
  label: string;
  ignore: string;
  agent?: string;
  route?: string;
  readyOnly?: boolean;
};
type Item = { state: string; labels: string[]; assignee: string | null; delegate: string | null };
export function eligible(rule: Rule, item: Item) {
  const has = (label: string) => item.labels.includes(label);
  const owner = item.delegate ?? item.assignee;
  if (
    item.state !== rule.state ||
    has(rule.ignore) ||
    (rule.route && !has(rule.route)) ||
    (owner !== null && owner !== rule.agent)
  )
    return false;
  return has(rule.label) || rule.readyOnly === true || (owner !== null && owner === rule.agent);
}
type Row = Record<string, unknown>;
export function stale(rows: Row[], head: string, now: number, hours = 12) {
  const latest = new Map<number, Row>();
  for (const row of rows) {
    if (row.head_sha !== head || row.event !== "push") continue;
    const { workflow_id: key, run_number: n } = row;
    ok(positiveId(key) && positiveId(n) && positiveId(row.id));
    const previous = latest.get(key);
    if (!previous || Number(previous.run_number) < n) latest.set(key, row);
  }
  return [...latest.values()].filter(
    (row) =>
      row.status === "completed" &&
      row.conclusion === "failure" &&
      typeof row.updated_at === "string" &&
      Date.parse(row.updated_at) <= now - hours * 3600000,
  );
}
export type Task = {
  source: string;
  id: string;
  revision: string;
  identifier?: string;
  priority: number;
  goal?: string;
  publicApproved?: boolean;
  action: string;
  parent?: { pr: number; branch: string; sha: string };
};
