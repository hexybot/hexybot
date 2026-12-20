import type { DatabaseSync } from "node:sqlite";
import { json } from "./connectors/http.ts";
import {
  follow,
  followActor,
  IncompleteFollowEvidence,
  isTracked,
  type nextStep,
} from "./follow.ts";
import { GitHubStatusError, object, requireValue as ok, positiveId, Rest } from "./github/rest.ts";
import { type InboxRepair, repairPull, UncertainRepair } from "./inbox-repair.ts";
import { checkTransientStatus, TransientRequestError } from "./transient.ts";

type Policy = Parameters<typeof follow>[3] & {
  timers?: boolean;
  origin: string;
  installation: number;
  repo: string;
  repoId: number;
  branch: string;
  author: number;
};

class InboxAccessError extends Error {}
function unavailable(operation: string, error: unknown) {
  const reason =
    error instanceof InboxAccessError ||
    (error instanceof GitHubStatusError && [401, 403].includes(error.status))
      ? "access"
      : error instanceof TransientRequestError ||
          (error instanceof DOMException && error.name === "TimeoutError")
        ? "transient"
        : error instanceof GitHubStatusError
          ? "rejected"
          : "failed";
  return { step: "unavailable" as const, operation, reason };
}

// Webhooks schedule a fresh read. Only the local policy selects eligible drafts.
export async function syncPulls(
  db: DatabaseSync,
  policy: Policy,
  key: string,
  token: string,
  request: typeof fetch = fetch,
  now = Date.now(),
  repair?: InboxRepair,
) {
  const { origin, installation, repo, repoId, branch, author } = policy;
  const endpoint = new URL(origin);
  ok(
    endpoint.protocol === "https:" &&
      endpoint.origin === origin &&
      positiveId(installation) &&
      positiveId(repoId) &&
      positiveId(author) &&
      typeof branch === "string" &&
      branch.length > 0 &&
      /^[-\w]+\/[-\w.]+$/.test(repo) &&
      !repo.includes("..") &&
      /^[a-f0-9]{64}$/.test(key) &&
      token,
  );
  const tenant = `${installation}/${repoId}`;
  const updates: number[][] = [];
  const poll = async (ack: string[], timers?: number[][]) => {
    const response = await request(`${origin}/inbox/${tenant}`, {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(5000),
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
      body: JSON.stringify({ ack, timers }),
    });
    if (!response.ok || response.redirected) {
      void response.body?.cancel().catch(() => {});
      if ([401, 403].includes(response.status)) throw new InboxAccessError();
      checkTransientStatus(response.status);
      throw new Error();
    }
    return json(response);
  };
  ok(!db.isTransaction);
  db.exec(
    "CREATE TABLE IF NOT EXISTS pending_pulls (tenant TEXT, pr INTEGER, PRIMARY KEY(tenant,pr)); CREATE TABLE IF NOT EXISTS pull_scan (tenant TEXT PRIMARY KEY, page INTEGER NOT NULL)",
  );
  const enqueue = db.prepare("INSERT OR IGNORE INTO pending_pulls VALUES(?,?)");
  const timed = policy.timers === true;
  db.exec(`CREATE TABLE IF NOT EXISTS pull_timers(tenant TEXT,pr INTEGER,revision TEXT,reason TEXT,since INTEGER,due INTEGER,attempt INTEGER,PRIMARY KEY(tenant,pr));
  CREATE INDEX IF NOT EXISTS pull_due ON pull_timers(tenant,due);
  CREATE TABLE IF NOT EXISTS pull_pause(tenant TEXT PRIMARY KEY,until_ms INTEGER);
  CREATE TABLE IF NOT EXISTS pull_discovery(tenant TEXT PRIMARY KEY,due INTEGER)`);
  if (timed)
    db.prepare(
      "INSERT OR IGNORE INTO pending_pulls SELECT tenant,pr FROM pull_timers WHERE tenant=? AND due<=? ORDER BY due",
    ).run(tenant, now);
  function schedule(pr: number, revision: string, reason: string, seconds: number) {
    const old = db.prepare("SELECT * FROM pull_timers WHERE tenant=? AND pr=?").get(tenant, pr);
    const same = old?.revision === revision && old.reason === reason;
    const since = same ? Number(old.since) : now;
    const attempt = same ? Number(old.attempt) + 1 : 1;
    const escalate =
      now - since >= 1800000 && !["draft-ready", "ready-for-human", "wait-owners"].includes(reason);
    const delay =
      reason === "transient"
        ? ([60, 120, 300][attempt - 1] ?? 900)
        : escalate
          ? Math.max(900, seconds)
          : seconds;
    const due = Math.max(
      now + 1000 * delay,
      Number(
        db.prepare("SELECT until_ms FROM pull_pause WHERE tenant=?").get(tenant)?.until_ms ?? 0,
      ),
    );
    db.prepare("INSERT OR REPLACE INTO pull_timers VALUES(?,?,?,?,?,?,?)").run(
      tenant,
      pr,
      revision,
      reason,
      since,
      due,
      attempt,
    );
    if (due <= now + 7200000) updates.push([pr, due]);
    return { since, due, attempt, escalate, reason };
  }
  const decisions = [];
  let operation = "inbox";
  try {
    const rows = await poll([]);
    ok(Array.isArray(rows) && rows.length <= 50);
    const ack = rows.map((row) => {
      const { pr, hash } = object(row);
      ok(positiveId(pr) && typeof hash === "string" && /^[a-f0-9]{64}$/.test(hash));
      operation = "storage";
      enqueue.run(tenant, pr);
      operation = "inbox";
      return hash;
    });
    // Commit the handoff before acknowledging. A lost response only repeats reads.
    operation = "acknowledgement";
    if (ack.length) await poll(ack);
  } catch (error) {
    decisions.push(unavailable(operation, error));
  }
  function pause(error: unknown) {
    if (!timed || !(error instanceof TransientRequestError) || !error.retryAt) return false;
    db.prepare("INSERT OR REPLACE INTO pull_pause VALUES(?,?)").run(tenant, error.retryAt);
    return true;
  }
  if (
    timed &&
    Number(db.prepare("SELECT until_ms FROM pull_pause WHERE tenant=?").get(tenant)?.until_ms) > now
  )
    return decisions;
  const api = new Rest(token, request);
  const root = `/repos/${repo}/pulls`;
  function tracked(value: unknown) {
    const pull = object(value);
    const head = object(pull.head);
    if (!head.repo) return false;
    const sha = head.sha;
    ok(typeof sha === "string");
    return isTracked(pull, { repoId, branch, sha, author });
  }
  const start = db.prepare("SELECT page FROM pull_scan WHERE tenant=?").get(tenant)?.page ?? 1;
  ok(positiveId(start));
  // Bound each poll without letting a long or failed scan starve pending reads.
  try {
    const scan = Number(
      db.prepare("SELECT due FROM pull_discovery WHERE tenant=?").get(tenant)?.due ?? 0,
    );
    if (!timed || now >= scan)
      for (let n = start; n < start + 10; n++) {
        operation = "discovery";
        const page = await api.json(`${root}?state=open&per_page=100&page=${n}`);
        ok(Array.isArray(page.data));
        const found = page.data.filter(tracked);
        operation = "storage";
        for (const pull of found) {
          const timer =
            timed &&
            db
              .prepare("SELECT revision,due FROM pull_timers WHERE tenant=? AND pr=?")
              .get(tenant, pull.number);
          if (!timer || timer.revision !== object(pull.head).sha || Number(timer.due) <= now)
            enqueue.run(tenant, pull.number);
        }
        if (timed)
          db.prepare("INSERT OR REPLACE INTO pull_discovery VALUES(?,?)").run(
            tenant,
            page.next ? now : now + 900000,
          );
        db.prepare("INSERT OR REPLACE INTO pull_scan VALUES(?,?)").run(
          tenant,
          page.next ? n + 1 : 1,
        );
        if (!page.next) break;
      }
  } catch (error) {
    decisions.push(unavailable(operation, error));
    if (pause(error)) return decisions;
  }
  for (const row of db
    .prepare("SELECT pr FROM pending_pulls WHERE tenant=? ORDER BY rowid LIMIT 20")
    .all(tenant)) {
    const pr = row.pr;
    ok(positiveId(pr));
    try {
      operation = "pull";
      const live = object((await api.json(`${root}/${pr}`)).data);
      ok(live.number === pr);
      let decision:
        | {
            pr: number;
            sha: string;
            step: ReturnType<typeof nextStep> | "inspect-evidence";
            inspectChecks?: boolean;
            repair?: string;
          }
        | undefined;
      let missing = false;
      if (tracked(live)) {
        const sha = object(live.head).sha;
        ok(typeof sha === "string");
        operation = "follow";
        try {
          const result = await follow(repo, pr, token, policy, request, {
            repoId,
            branch,
            sha,
            author,
          });
          let outcome: string | undefined;
          if (
            repair &&
            live.draft === true &&
            (result.step === "changes-requested" || result.step === "fix-ci")
          ) {
            operation = "repair";
            outcome = await repairPull(
              db,
              repair,
              {
                repo,
                repoId,
                installation,
                pr,
                head: sha,
                branch,
                author,
                reviewers: policy.reviewers,
                readToken: token,
                request,
              },
              result.step === "fix-ci" ? (result.failedSuites ?? []) : undefined,
            );
          }
          missing = result.missingCheck === true;
          decision = {
            pr,
            sha,
            step: result.step,
            ...(outcome ? { repair: outcome } : {}),
            ...(result.inspectChecks ? { inspectChecks: true } : {}),
          };
        } catch (error) {
          if (!(error instanceof IncompleteFollowEvidence)) throw error;
          decision = { pr, sha, step: "inspect-evidence" };
        }
      }
      operation = "storage";
      if (timed && !decision) {
        db.prepare("DELETE FROM pull_timers WHERE tenant=? AND pr=?").run(tenant, pr);
        updates.push([pr, 0]);
      }
      if (timed && decision) {
        const { step, sha, inspectChecks } = decision;
        const actor =
          inspectChecks || step === "inspect-evidence" ? "PR author" : followActor(step);
        const reason = inspectChecks ? "stopped" : missing ? "missing-check" : step;
        const seconds =
          step === "wait-mergeability"
            ? 30
            : missing
              ? 300
              : step === "wait-ci" && !inspectChecks
                ? 600
                : step === "wait-review"
                  ? 900
                  : 3600;
        Object.assign(decision, { actor, ...schedule(pr, sha, reason, seconds) });
      }
      db.prepare("DELETE FROM pending_pulls WHERE tenant=? AND pr=?").run(tenant, pr);
      if (decision) decisions.push(decision);
    } catch (error) {
      const cause = error instanceof UncertainRepair ? error.cause : error;
      const failure = {
        ...unavailable(operation, cause),
        ...(error instanceof UncertainRepair ? { repair: "uncertain", sha: error.head } : {}),
      };
      if (timed && operation !== "storage") {
        pause(cause);
        const retry = schedule(pr, "", failure.reason, 900);
        db.prepare("DELETE FROM pending_pulls WHERE tenant=? AND pr=?").run(tenant, pr);
        decisions.push({ pr, ...failure, ...retry, actor: "Operator" });
        if (failure.reason === "transient") break;
        continue;
      }
      decisions.push({ pr, ...failure });
      if (operation === "storage") break;
      // A replacement gets a new rowid behind the unprocessed entries.
      db.prepare("INSERT OR REPLACE INTO pending_pulls VALUES(?,?)").run(tenant, pr);
      if (failure.reason === "transient") break;
    }
  }
  if (updates.length)
    try {
      await poll([], updates);
    } catch (error) {
      decisions.push(unavailable("timers", error));
    }
  return decisions;
}
