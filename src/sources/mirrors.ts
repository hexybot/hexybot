import type { DatabaseSync } from "node:sqlite";
import { id } from "../connectors/http.ts";
import { digest } from "../core.ts";
import { requireValue as ok } from "../github/rest.ts";
import type { Tracker } from "./trackers.ts";

export type Mirror = { plan: string; ticket: string; linear: string; issue: string };

export function mirrorClaims(
  db: DatabaseSync,
  trackers: Record<string, Tracker>,
  pairs: Mirror[],
  jobKey: (source: string, issue: string) => string,
) {
  const rules = new Map<string, { group: string; side: string; pair: Mirror }>();
  const jobs = new Map<string, Map<string, string>>();
  for (const pair of pairs) {
    const plan = trackers[id(pair.plan)],
      linear = trackers[id(pair.linear)];
    ok(
      plan?.kind === "itsaplan" && linear?.kind === "linear" && /^[1-9]\d*$/.test(id(pair.ticket)),
    );
    if (linear.project === "unprojected") ok(linear.issue === pair.issue);
    const group = digest([
      plan.endpoint,
      plan.tenant,
      plan.project,
      pair.ticket,
      linear.tenant,
      linear.scope,
      linear.project,
      id(pair.issue),
    ]);
    const keys = new Map<string, string>();
    jobs.set(group, keys);
    for (const [source, b] of Object.entries(trackers)) {
      const samePlan =
        b.kind === "itsaplan" &&
        b.endpoint === plan.endpoint &&
        b.tenant === plan.tenant &&
        b.project === plan.project;
      const sameLinear =
        b.kind === "linear" &&
        b.tenant === linear.tenant &&
        b.scope === linear.scope &&
        b.project === linear.project &&
        b.issue === linear.issue;
      if (!samePlan && !sameLinear) continue;
      const key = JSON.stringify([source, samePlan ? pair.ticket : pair.issue]);
      ok(!rules.has(key));
      keys.set(jobKey(source, samePlan ? pair.ticket : pair.issue), b.kind);
      rules.set(key, { group, side: b.kind, pair });
    }
  }
  db.exec(
    "CREATE TABLE IF NOT EXISTS mirror_claims (identity TEXT PRIMARY KEY, owner TEXT NOT NULL)",
  );
  return async (
    source: string,
    issue: string,
    occupied: (pair: Mirror) => Promise<boolean>,
    current: () => boolean,
    mode: "observe" | "enforce" | undefined,
  ) => {
    const rule = rules.get(JSON.stringify([source, issue]));
    if (!rule) return true;
    ok(mode === "observe" || mode === "enforce");
    const read = () =>
      db.prepare("SELECT owner FROM mirror_claims WHERE identity=?").get(rule.group)?.owner;
    const owner = read();
    if (owner !== undefined) return owner === rule.side;
    // Preserve work that began before the two tickets were linked.
    const prior = new Set<string>();
    for (const [key, side] of jobs.get(rule.group) ?? []) {
      if (db.prepare("SELECT 1 FROM source_jobs WHERE key=?").get(key)) prior.add(side);
    }
    if (prior.size > 1) return "conflict" as const;
    const other = rule.side === "linear" ? "itsaplan" : "linear";
    const preferred =
      prior.values().next().value ?? ((await occupied(rule.pair)) ? other : rule.side);
    ok(current());
    if (preferred !== rule.side) return false;
    // The caller reserves ownership in the same transaction as the job and budget.
    return () => {
      ok(current());
      db.prepare("INSERT OR IGNORE INTO mirror_claims VALUES(?,?)").run(rule.group, preferred);
      return read() === rule.side;
    };
  };
}
