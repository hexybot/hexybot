import { closeSync, lstatSync, openSync } from "node:fs";
import { isAbsolute } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { requireValue as ok } from "../github/rest.ts";
import type { Scan } from "./local.ts";
import { rules } from "./rules.ts";

type VerifiedRelease = {
  commit: string;
  sha256: string;
  policyDigest: string;
  trustDigest: string;
  checkedAt: string;
  evidenceDigest: string;
};
type Evidence = ReturnType<typeof evidence>;
export function evidence(report: Scan) {
  const { commit, date, revision, frameworks, coverage, summary, policyDigest, scope } = report;
  return {
    commit,
    date,
    revision,
    frameworks,
    coverage,
    summary,
    policyDigest,
    scope,
    findings: report.findings.map(
      ({ fingerprint, rule, path, line, status, controls, owner, exception, severity }) => ({
        fingerprint,
        rule,
        path,
        line,
        status,
        controls,
        owner,
        exception,
        severity,
      }),
    ),
  };
}
// Match as a multiset so adding a second identical line remains visible.
export function delta(current: Evidence, prior?: Evidence) {
  const remaining = prior?.findings.slice() ?? [];
  const added: string[] = [],
    recurring: string[] = [];
  if (prior)
    for (const item of current.findings) {
      const index = remaining.findIndex((f) => f.fingerprint === item.fingerprint);
      if (index < 0) added.push(item.fingerprint);
      else {
        remaining.splice(index, 1);
        recurring.push(item.fingerprint);
      }
    }
  const partial = current.coverage.partial || prior?.coverage.partial;
  return {
    baseline: !prior,
    previous: prior?.commit,
    new: added,
    recurring,
    resolved: partial
      ? []
      : remaining.map(({ fingerprint, path, line, rule, controls }) => ({
          fingerprint,
          path,
          line,
          rule,
          controls,
          fix: rules.find((r) => r.id === rule)?.fix,
        })),
  };
}
export function journal(file: string, ids: string[], write: boolean) {
  ok(isAbsolute(file) && ids.length > 0 && ids.length <= 100 && new Set(ids).size === ids.length);
  const owner = ids[0]?.split("/")[0];
  ok(ids.every((id) => /^[1-9]\d{0,18}\/[1-9]\d{0,18}$/.test(id) && id.split("/")[0] === owner));
  if (write) {
    try {
      closeSync(openSync(file, "wx", 0o600));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
  }
  const info = lstatSync(file);
  ok(info.isFile() && info.nlink === 1 && (info.mode & 0o077) === 0);
  const db = new DatabaseSync(file, { readOnly: !write, timeout: 5000 });
  try {
    if (write)
      db.exec(
        "CREATE TABLE IF NOT EXISTS compliance_runs(repo TEXT NOT NULL, stamp TEXT NOT NULL, data TEXT NOT NULL); CREATE INDEX IF NOT EXISTS compliance_repo ON compliance_runs(repo);",
      );
    function version(id: string) {
      return (
        db.prepare("SELECT max(rowid) AS id FROM compliance_runs WHERE repo=?").get(id)?.id ?? null
      );
    }
    function history(id: string, limit = 100) {
      ok(ids.includes(id));
      return db
        .prepare("SELECT stamp,data FROM compliance_runs WHERE repo=? ORDER BY rowid DESC LIMIT ?")
        .all(id, limit)
        .map((row) => ({ at: String(row.stamp), ...(JSON.parse(String(row.data)) as Evidence) }));
    }
    return {
      history,
      version,
      // Keep the previous verified release separate from ordinary tree scans.
      // No lock is held while hashing the artifact or checking signatures.
      checkpoint(id: string, scope: string, current?: VerifiedRelease) {
        ok(write && ids.includes(id));
        db.exec(
          "CREATE TABLE IF NOT EXISTS compliance_releases(repo TEXT NOT NULL, scope TEXT NOT NULL, data TEXT NOT NULL, PRIMARY KEY(repo,scope))",
        );
        db.exec("BEGIN IMMEDIATE");
        try {
          const row = db
            .prepare("SELECT data FROM compliance_releases WHERE repo=? AND scope=?")
            .get(id, scope);
          const previous = row ? (JSON.parse(String(row.data)) as VerifiedRelease) : undefined;
          const recorded = !!current && (!previous || previous.checkedAt <= current.checkedAt);
          if (recorded)
            db.prepare("INSERT OR REPLACE INTO compliance_releases VALUES (?,?,?)").run(
              id,
              scope,
              JSON.stringify(current),
            );
          db.exec("COMMIT");
          return { recorded, previous: previous && { ...previous, stale: true } };
        } catch (error) {
          db.exec("ROLLBACK");
          throw error;
        }
      },
      portfolio() {
        return ids.map((id) => {
          const current = history(id, 1)[0];
          if (!current) return { id, status: "unknown" };
          const { commit, at, frameworks, summary, coverage } = current;
          return {
            id,
            commit,
            at,
            frameworks,
            summary,
            coverage,
            status: coverage.partial ? "partial" : "recorded",
          };
        });
      },
      record(id: string, report: Scan, expected: ReturnType<typeof version>) {
        ok(ids.includes(id) && write);
        const data = JSON.stringify(evidence(report));
        db.exec("BEGIN IMMEDIATE");
        try {
          if (version(id) !== expected) {
            db.exec("ROLLBACK");
            return false;
          }
          db.prepare("INSERT INTO compliance_runs VALUES (?,?,?)").run(
            id,
            new Date().toISOString(),
            data,
          );
          db.prepare(
            "DELETE FROM compliance_runs WHERE repo=? AND rowid NOT IN (SELECT rowid FROM compliance_runs WHERE repo=? ORDER BY rowid DESC LIMIT 100)",
          ).run(id, id);
          db.exec("COMMIT");
          return true;
        } catch (error) {
          db.exec("ROLLBACK");
          throw error;
        }
      },
      close: () => db.close(),
    };
  } catch (error) {
    db.close();
    throw error;
  }
}
