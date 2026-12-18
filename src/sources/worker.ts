import type { DatabaseSync } from "node:sqlite";
import { https, id, secret, send } from "../connectors/http.ts";
import { digest } from "../core.ts";
import { draft } from "../drafts/index.ts";
import { requireValue as ok } from "../github/rest.ts";
import { chat, route } from "../review.ts";
import { github, type Repository } from "./github.ts";
import type { Task } from "./select.ts";
import { type Tracker, tracker } from "./trackers.ts";
import { type Suite, verifyPull } from "./verification.ts";

type Scope = { paths: string[]; check: string[]; image: string; regression?: string[] };
export type Policy = Repository & {
  verification?: Suite[];
  trackers?: Record<string, Tracker>;
  maintenance?: ("secrets" | "scanning" | "dependencies" | "ci" | "updates")[];
  hours?: number;
  pullOwners?: number[];
  drafts?: Record<string, Scope>;
  provider?: string;
  model?: string;
  notifyEnv?: string;
  maxAttempts?: number;
  dailyLimit?: number;
};
type Feed = {
  list: () => Promise<Task[]>;
  report?: (issue: string, body: string) => Promise<void>;
};
type Options = {
  env: NodeJS.ProcessEnv;
  request: typeof fetch;
  current: () => boolean;
  publish?: typeof draft;
  now?: () => number;
};
export async function reconcile(
  c: Policy,
  db: DatabaseSync,
  { env, request, current, publish = draft, now = Date.now }: Options,
) {
  const api = github(c, secret(env, "HEXYBOT_SOURCE_READ"), request);
  const repo = await api.identity();
  const feeds = new Map<string, Feed>();
  const reserved = ["ci", "pullCi", "updates", "secrets", "scanning", "dependencies"];
  const max = c.maxAttempts ?? 3,
    limit = c.dailyLimit ?? 6;
  ok(
    Number.isInteger(max) &&
      max > 0 &&
      max <= 5 &&
      Number.isInteger(limit) &&
      limit > 0 &&
      limit <= 100,
  );
  for (const [name, config] of Object.entries(c.trackers ?? {})) {
    ok(!reserved.includes(id(name)));
    feeds.set(name, {
      list: () => tracker(name, config, env, request).list(),
      report: (issue, body) => tracker(name, config, env, request).report(issue, body),
    });
  }
  for (const name of c.maintenance ?? []) {
    ok(reserved.includes(name));
    feeds.set(name, {
      list: () =>
        name === "ci"
          ? api.ci(c.hours ?? 12, now())
          : name === "updates"
            ? api.updates(now())
            : api.alerts(name),
    });
  }
  if (c.pullOwners)
    feeds.set("pullCi", { list: () => api.updates(now(), c.pullOwners, c.hours ?? 12) });
  db.exec(`CREATE TABLE IF NOT EXISTS published_trees(key TEXT PRIMARY KEY, tree TEXT, revision TEXT, reported INTEGER DEFAULT 0);
 CREATE TABLE IF NOT EXISTS source_jobs (
 key TEXT PRIMARY KEY, attempts INTEGER DEFAULT 0, state TEXT, until_ms INTEGER, url TEXT);
 CREATE TABLE IF NOT EXISTS source_budget (repo INTEGER, day INTEGER, count INTEGER, PRIMARY KEY(repo,day));`);
  const summary: { source: string; id?: string; action: string; url?: string }[] = [];
  const tasks: Task[] = [];
  for (const [source, feed] of feeds) {
    try {
      tasks.push(...(await feed.list()));
    } catch {
      summary.push({ source, action: "unavailable-or-incomplete" });
    }
  }
  let ran = false;
  for (const task of tasks.sort((a, b) => a.priority - b.priority)) {
    const { source, id: issue, action, goal } = task;
    const item = { source, id: issue };
    const feed = feeds.get(source);
    ok(feed);
    const external = !reserved.includes(source);
    const scope = c.drafts && Object.hasOwn(c.drafts, source) ? c.drafts[source] : undefined;
    const binding = c.trackers?.[source];
    const key = digest([
      c.repoId,
      c.repo,
      source,
      issue,
      external
        ? [binding?.tenant, binding?.scope, binding?.project, binding?.endpoint]
        : task.revision,
    ]);
    async function checkSuites(url: string) {
      ok(feed && c.verification && current());
      const row = db.prepare("SELECT * FROM published_trees WHERE key=?").get(key);
      ok(
        row &&
          row.revision === task.revision &&
          typeof row.tree === "string" &&
          url.startsWith(`https://github.com/${c.repo}/pull/`),
      );
      const authorize = async () => {
        ok(
          feed &&
            current() &&
            (await feed.list()).some((t) => digest(t) === digest(task)) &&
            current(),
        );
      };
      const result = await verifyPull(c.verification, {
        db,
        repo: c,
        api,
        pr: Number(url.split("/").at(-1)),
        tree: row.tree,
        env,
        request,
        authorize,
      });
      summary.push({ ...item, url, action: `verification-${result}` });
      if (result === "passed" && binding?.writeEnv && feed.report && !row.reported) {
        await authorize();
        if (
          db.prepare("UPDATE published_trees SET reported=1 WHERE key=? AND reported=0").run(key)
            .changes
        )
          await feed.report(issue, `Required checks passed. Ready for QA: ${url}`);
      }
    }
    const previous = db.prepare("SELECT * FROM source_jobs WHERE key=?").get(key);
    if (previous?.state === "published" || previous?.state === "notified") {
      if (c.verification && previous.url) {
        try {
          await checkSuites(String(previous.url));
        } catch {
          summary.push({ ...item, action: "verification-blocked" });
        }
        continue;
      }
      summary.push({
        ...item,
        action: String(previous.state),
        ...(previous.url ? { url: String(previous.url) } : {}),
      });
      continue;
    }
    const restricted = !repo.private && (source === "dependencies" || source === "scanning");
    const notify = (!goal || restricted) && c.notifyEnv;
    if (
      !notify &&
      (!scope ||
        !goal ||
        ran ||
        (!repo.private &&
          ((external && !task.publicApproved) ||
            source === "dependencies" ||
            source === "scanning")))
    ) {
      summary.push({
        ...item,
        action: goal
          ? !repo.private && external && !task.publicApproved
            ? "private-repository-required"
            : `pending-${action}`
          : action,
      });
      continue;
    }
    const day = Math.floor(now() / 86400000);
    db.exec("BEGIN IMMEDIATE");
    let claimed = false;
    try {
      const budget = db
        .prepare("SELECT count FROM source_budget WHERE repo=? AND day=?")
        .get(c.repoId, day);
      if (notify || Number(budget?.count ?? 0) < limit) {
        claimed = !!db
          .prepare(`INSERT INTO source_jobs(key,attempts,state,until_ms) VALUES(?,1,'running',?)
 ON CONFLICT(key) DO UPDATE SET attempts=attempts+1,state='running',until_ms=excluded.until_ms
 WHERE attempts<? AND state IN ('running','failed') AND until_ms<=?`)
          .run(key, now() + 1800000, max, now()).changes;
        if (claimed && !notify)
          db.prepare(
            "INSERT INTO source_budget VALUES(?,?,1) ON CONFLICT(repo,day) DO UPDATE SET count=count+1",
          ).run(c.repoId, day);
      }
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
    if (!claimed) {
      summary.push({
        ...item,
        action: Number(previous?.attempts) >= max ? "attempt-limit" : "deferred",
      });
      continue;
    }
    const finish = (state: string, url?: string) =>
      db
        .prepare("UPDATE source_jobs SET state=?,url=?,until_ms=? WHERE key=?")
        .run(state, url ?? null, now() + 900000, key);
    try {
      ok(current());
      if (notify) {
        const response = await send(request, https(secret(env, c.notifyEnv)), {
          method: "POST",
          headers: { "content-type": "application/json", "Idempotency-Key": key },
          body: JSON.stringify({
            ...item,
            repoId: c.repoId,
            action: restricted ? "private-review" : action,
            priority: task.priority,
          }),
        });
        await response.body?.cancel();
        finish("notified");
        summary.push({ ...item, action: "notified" });
        continue;
      }
      ok(scope && goal);
      ran = true;
      const signal = AbortSignal.timeout(900000);
      const authorize = async () => {
        signal.throwIfAborted();
        ok(current());
        const fresh = await api.identity();
        ok(
          fresh.head === repo.head &&
            fresh.private === repo.private &&
            fresh.branch === repo.branch,
        );
        const matches = (await feed.list()).filter((t) => t.id === issue);
        ok(matches.length === 1 && digest(matches[0]) === digest(task) && current());
        signal.throwIfAborted();
      };
      await authorize();
      const { url, tree } = await publish({
        repo: c.repo,
        taskId: key.slice(0, 32),
        goal,
        base: task.parent?.sha ?? repo.head,
        paths: scope.paths,
        check: scope.check,
        image: scope.image,
        regression: scope.regression,
        repairBaseline: action === "repair",
        parent: task.parent && {
          ...task.parent,
          takeover: async () => {
            ok(current());
          },
        },
        token: secret(env, "HEXYBOT_SOURCE_WRITE"),
        engine: chat(
          route(c.provider ?? "command-code", c.model),
          secret(env, "HEXYBOT_MODEL_KEY"),
          request,
        ),
        request,
        signal,
        authorize,
      });
      finish("published", url);
      summary.push({ ...item, action: "published", url });
      if (c.verification) {
        try {
          db.prepare("INSERT INTO published_trees(key,tree,revision) VALUES(?,?,?)").run(
            key,
            tree,
            task.revision,
          );
          await checkSuites(url);
        } catch {
          summary.push({ ...item, action: "verification-blocked", url });
        }
      } else if (feed.report && binding?.writeEnv) {
        try {
          await authorize();
          await feed.report(issue, `Verified draft ready for QA: ${url}`);
        } catch {
          summary.push({ ...item, action: "report-failed", url });
        }
      }
    } catch {
      finish("failed");
      summary.push({ ...item, action: "blocked" });
    }
  }
  return summary;
}
