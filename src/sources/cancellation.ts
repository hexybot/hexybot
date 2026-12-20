import type { DatabaseSync } from "node:sqlite";
import { secret } from "../connectors/http.ts";
import { digest } from "../core.ts";
import { object, requireValue as ok, positiveId } from "../github/rest.ts";
import type { github } from "./github.ts";
import { type Tracker, tracker } from "./trackers.ts";

export function cancelBinding(c: Tracker) {
  return digest([c.tenant, c.scope, c.teamVisibility, c.project, c.label, c.cancelAuthor]);
}

export async function cancellations(
  db: DatabaseSync,
  api: ReturnType<typeof github>,
  repo: string,
  repoId: number,
  branch: string,
  source: string,
  c: Tracker,
  active: Set<string>,
  env: NodeJS.ProcessEnv,
  request: typeof fetch,
  current: () => boolean,
) {
  const results = [];
  const feed = tracker(source, c, env, request);
  for (const row of db
    .prepare(
      "SELECT w.*,s.url FROM label_watch w JOIN source_jobs s USING(key) WHERE w.source=? AND w.binding=? AND s.state='published'",
    )
    .all(source, cancelBinding(c))) {
    const issue = String(row.issue);
    if (active.has(issue)) continue;
    const item = { source, id: issue };
    try {
      const url = String(row.url),
        pr = Number(url.split("/").at(-1));
      ok(positiveId(pr) && url === `https://github.com/${repo}/pull/${pr}`);
      const path = `/pulls/${pr}`;
      async function state() {
        const pull = object(await api.get(path));
        const base = object(pull.base),
          user = object(pull.user);
        ok(
          pull.number === pr &&
            object(base.repo).id === repoId &&
            base.ref === branch &&
            user.type === "Bot" &&
            user.id === c.cancelAuthor,
        );
        if (pull.state === "closed") {
          ok(typeof pull.merged === "boolean");
          return pull.merged ? "completed" : "cancelled";
        }
        const head = object(pull.head);
        ok(
          pull.state === "open" &&
            pull.merged === false &&
            object(head.repo).id === repoId &&
            head.sha === row.head &&
            head.ref === `hexybot/draft-${String(row.key).slice(0, 32)}`,
        );
        return "open";
      }
      if (!(await feed.untagged(issue))) continue;
      let result = await state();
      if (result === "open") {
        if (!(await feed.untagged(issue))) continue;
        result = await state();
        if (result === "open") {
          ok(current());
          const token = secret(env, "HEXYBOT_SOURCE_WRITE");
          try {
            const response = await request(`https://api.github.com/repos/${repo}${path}`, {
              method: "PATCH",
              redirect: "error",
              headers: { authorization: "Bearer " + token, "content-type": "application/json" },
              body: JSON.stringify({ state: "closed" }),
              signal: AbortSignal.timeout(15000),
            });
            await response.body?.cancel();
          } catch {
            /* A lost response may still have closed the PR. */
          }
          result = await state();
        }
      }
      ok(result !== "open" && current());
      db.prepare("UPDATE source_jobs SET state=? WHERE key=? AND state='published' AND url=?").run(
        result,
        String(row.key),
        url,
      );
      results.push({ ...item, url, action: result });
    } catch {
      results.push({ ...item, action: "cancel-blocked" });
    }
  }
  return results;
}
