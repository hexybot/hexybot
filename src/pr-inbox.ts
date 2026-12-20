import type { DatabaseSync } from "node:sqlite";
import { json, send } from "./connectors/http.ts";
import { follow, isTracked } from "./follow.ts";
import { object, requireValue as ok, positiveId, Rest } from "./github/rest.ts";

type Policy = Parameters<typeof follow>[3] & {
  origin: string;
  installation: number;
  repo: string;
  repoId: number;
  branch: string;
  author: number;
};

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
  const poll = async (ack: string[]) =>
    json(
      await send(request, `${origin}/inbox/${tenant}`, {
        method: "POST",
        headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
        body: JSON.stringify({ ack }),
      }),
    );
  ok(!db.isTransaction);
  const rows = await poll([]);
  ok(Array.isArray(rows) && rows.length <= 50);
  db.exec(
    "CREATE TABLE IF NOT EXISTS pending_pulls (tenant TEXT, pr INTEGER, PRIMARY KEY(tenant,pr))",
  );
  const enqueue = db.prepare("INSERT OR IGNORE INTO pending_pulls VALUES(?,?)");
  const ack = rows.map((row) => {
    const { pr, hash } = object(row);
    ok(positiveId(pr) && typeof hash === "string" && /^[a-f0-9]{64}$/.test(hash));
    enqueue.run(tenant, pr);
    return hash;
  });
  // Commit the handoff before acknowledging. A lost response only repeats reads.
  if (ack.length) await poll(ack);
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
  for (let n = 1; n <= 10; n++) {
    const page = await api.json(`${root}?state=open&per_page=100&page=${n}`);
    ok(Array.isArray(page.data));
    for (const pull of page.data) if (tracked(pull)) enqueue.run(tenant, pull.number);
    if (!page.next) break;
    ok(n < 10);
  }
  const decisions = [];
  for (const row of db
    .prepare("SELECT pr FROM pending_pulls WHERE tenant=? ORDER BY pr")
    .all(tenant)) {
    const pr = row.pr;
    ok(positiveId(pr));
    try {
      const live = object((await api.json(`${root}/${pr}`)).data);
      ok(live.number === pr);
      if (tracked(live)) {
        const sha = object(live.head).sha;
        ok(typeof sha === "string");
        const result = await follow(repo, pr, token, policy, request, {
          repoId,
          branch,
          sha,
          author,
        });
        decisions.push({ pr, sha, step: result.step });
      }
      db.prepare("DELETE FROM pending_pulls WHERE tenant=? AND pr=?").run(tenant, pr);
    } catch {
      decisions.push({ pr, step: "unavailable" });
    }
  }
  return decisions;
}
