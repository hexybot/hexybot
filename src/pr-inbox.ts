import type { DatabaseSync } from "node:sqlite";
import { json } from "./connectors/http.ts";
import { follow, IncompleteFollowEvidence, isTracked } from "./follow.ts";
import { GitHubStatusError, object, requireValue as ok, positiveId, Rest } from "./github/rest.ts";
import { checkTransientStatus, TransientRequestError } from "./transient.ts";

type Policy = Parameters<typeof follow>[3] & {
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
  const poll = async (ack: string[]) => {
    const response = await request(`${origin}/inbox/${tenant}`, {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(5000),
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
      body: JSON.stringify({ ack }),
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
    for (let n = start; n < start + 10; n++) {
      operation = "discovery";
      const page = await api.json(`${root}?state=open&per_page=100&page=${n}`);
      ok(Array.isArray(page.data));
      const found = page.data.filter(tracked);
      operation = "storage";
      for (const pull of found) enqueue.run(tenant, pull.number);
      db.prepare("INSERT OR REPLACE INTO pull_scan VALUES(?,?)").run(tenant, page.next ? n + 1 : 1);
      if (!page.next) break;
    }
  } catch (error) {
    decisions.push(unavailable(operation, error));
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
      let decision: { pr: number; sha: string; step: string; inspectChecks?: boolean } | undefined;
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
          decision = {
            pr,
            sha,
            step: result.step,
            ...(result.inspectChecks ? { inspectChecks: true } : {}),
          };
        } catch (error) {
          if (!(error instanceof IncompleteFollowEvidence)) throw error;
          decision = { pr, sha, step: "inspect-evidence" };
        }
      }
      operation = "storage";
      db.prepare("DELETE FROM pending_pulls WHERE tenant=? AND pr=?").run(tenant, pr);
      if (decision) decisions.push(decision);
    } catch (error) {
      const failure = unavailable(operation, error);
      decisions.push({ pr, ...failure });
      if (operation === "storage") break;
      // A replacement gets a new rowid behind the unprocessed entries.
      db.prepare("INSERT OR REPLACE INTO pending_pulls VALUES(?,?)").run(tenant, pr);
      if (failure.reason === "transient") break;
    }
  }
  return decisions;
}
