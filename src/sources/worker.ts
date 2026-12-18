import type { DatabaseSync } from "node:sqlite";
import { https, id, secret, send } from "../connectors/http.ts";
import { digest } from "../core.ts";
import { draft } from "../drafts/index.ts";
import { verify } from "../drafts/sandbox.ts";
import { targetPasses } from "../drafts/workflow.ts";
import { requireValue as ok } from "../github/rest.ts";
import { chat, type Engine, route } from "../review.ts";
import { github, type Repository } from "./github.ts";
import { type Coordination, type Decision, guard, revokeMissing, setup } from "./ownership.ts";
import type { Task } from "./select.ts";
import { type Tracker, tracker } from "./trackers.ts";
import { type Suite, verifyPull } from "./verification.ts";

type Scope = {
  buildPaths?: string[];
  contextPaths?: string[];
  revisions?: number;
  paths: string[];
  check: string[];
  image: string;
  regression?: string[];
};
export type Policy = Repository & {
  coordination?: Coordination;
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
  probe?: typeof targetPasses;
  now?: () => number;
  scheduled?: boolean;
};
// A slow provider must not keep working on a revoked ticket. Join any
// outstanding check before returning so it cannot race publication or db.close().
function interruptible(engine: Engine, authorize: () => Promise<void>): Engine {
  return async (system, data, signal, fallback) => {
    const controller = new AbortController();
    const combined = AbortSignal.any([signal, controller.signal]);
    let pending: Promise<void> | undefined;
    const timer = setInterval(() => {
      if (pending || combined.aborted) return;
      pending = authorize()
        .catch(() => controller.abort())
        .finally(() => {
          pending = undefined;
        });
    }, 30000);
    let result: string;
    try {
      result = await engine(system, data, combined, fallback);
    } finally {
      clearInterval(timer);
      await pending;
    }
    combined.throwIfAborted();
    return result;
  };
}
export async function reconcile(
  c: Policy,
  db: DatabaseSync,
  {
    env,
    request,
    current,
    publish = draft,
    probe = targetPasses,
    scheduled,
    now = Date.now,
  }: Options,
) {
  const coordination = c.coordination ?? {};
  setup(db, coordination);
  const namespace = (source: string) => {
    const b = c.trackers?.[source];
    return digest([c.repoId, c.repo, source, b?.tenant, b?.scope, b?.project, b?.endpoint]);
  };
  const taskKey = (t: Task) => {
    const b = c.trackers?.[t.source];
    return digest([
      c.repoId,
      c.repo,
      t.source,
      t.id,
      b ? [b.tenant, b.scope, b.project, b.endpoint] : t.revision,
    ]);
  };
  const api = github(c, secret(env, "HEXYBOT_SOURCE_READ"), request);
  const repo = await api.identity();
  // Share list reads within discovery only. Write gates always fetch fresh data.
  const pages = new Map<string, Promise<unknown>>();
  const initialRead = (path: string) => {
    const response = pages.get(path) ?? api.get(path);
    pages.set(path, response);
    return response;
  };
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
      list: () => tracker(name, config, env, request, true).list(),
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
  const summary: (Decision & { source: string; id?: string; url?: string })[] = [];
  const tasks: Task[] = [];
  for (const [source, feed] of feeds) {
    try {
      const list = await feed.list();
      ok(current());
      if (!reserved.includes(source))
        revokeMissing(db, namespace(source), new Set(list.map(taskKey)));
      tasks.push(...list);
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
    const key = taskKey(task);
    const previous = db.prepare("SELECT * FROM source_jobs WHERE key=?").get(key);
    let decision: Decision | undefined;
    const eligible = async () => {
      ok(current() && feed);
      const matches = (await feed.list()).filter((t) => t.id === issue);
      ok(matches.length === 1 && digest(matches[0]) === digest(task) && current());
    };
    const assigned = action === "assigned-elsewhere";
    if (assigned && !scope) continue;
    const regression = scope?.regression;
    const owner =
      external && scope && (assigned || (goal && (repo.private || task.publicApproved)))
        ? guard(db, api, coordination, {
            key,
            scheduled,
            initialRead,
            namespace: namespace(source),
            repoId: c.repoId,
            task,
            scope,
            now,
            current,
            published: previous?.url ? String(previous.url) : undefined,
            probe: regression
              ? () =>
                  probe(
                    {
                      repo: c.repo,
                      token: secret(env, "HEXYBOT_SOURCE_READ"),
                      base: repo.head,
                      image: scope.image,
                      buildPaths: scope.buildPaths,
                      request,
                      signal: AbortSignal.timeout(180000),
                      authorize: eligible,
                    },
                    regression,
                    verify,
                  )
              : undefined,
          })
        : undefined;
    async function ownership(preflight = false) {
      if (!owner) return;
      try {
        decision = await owner.inspect(repo, preflight);
        if (
          decision?.action === "needs-owner" &&
          coordination.notifyEnv &&
          coordination.mode !== "observe"
        ) {
          try {
            await eligible();
            const response = await send(request, https(secret(env, coordination.notifyEnv)), {
              method: "POST",
              headers: {
                "content-type": "application/json",
                "Idempotency-Key": digest([key, decision.handoff, now()]),
              },
              body: JSON.stringify({
                ...item,
                repoId: c.repoId,
                action: decision.action,
                reason: decision.reason,
                choices: ["watch", "stop", "handoff"],
              }),
            });
            await response.body?.cancel();
          } catch {
            decision = { ...decision, action: "owner-notification-uncertain" };
          }
        }
      } catch {
        decision = { action: "ownership-unavailable" };
      }
      ok(!decision && current());
    }
    if (owner) {
      try {
        await ownership(true);
      } catch {
        summary.push({ ...item, ...(decision ?? { action: "blocked" }) });
        continue;
      }
    }
    if (external && previous?.state === "published" && !owner) {
      summary.push({ ...item, action: "verification-blocked" });
      continue;
    }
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
        await ownership();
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
    if (previous?.state === "published" || previous?.state === "notified") {
      if (c.verification && previous.url) {
        try {
          await checkSuites(String(previous.url));
        } catch {
          summary.push({ ...item, ...(decision ?? { action: "verification-blocked" }) });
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
    if (external && coordination.mode === "observe") {
      summary.push({ ...item, action: "observation-only" });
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
    let attempt = 0;
    try {
      const budget = db
        .prepare("SELECT count FROM source_budget WHERE repo=? AND day=?")
        .get(c.repoId, day);
      if (notify || Number(budget?.count ?? 0) < limit) {
        attempt = Number(
          db
            .prepare(`INSERT INTO source_jobs(key,attempts,state,until_ms) VALUES(?,1,'running',?)
 ON CONFLICT(key) DO UPDATE SET attempts=attempts+1,state='running',until_ms=excluded.until_ms
 WHERE attempts<? AND state IN ('running','failed') AND until_ms<=? RETURNING attempts`)
            .get(key, now() + 1800000, max, now())?.attempts ?? 0,
        );
        if (attempt && !notify)
          db.prepare(
            "INSERT INTO source_budget VALUES(?,?,1) ON CONFLICT(repo,day) DO UPDATE SET count=count+1",
          ).run(c.repoId, day);
      }
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
    if (!attempt) {
      summary.push({
        ...item,
        action: Number(previous?.attempts) >= max ? "attempt-limit" : "deferred",
      });
      continue;
    }
    const finish = (state: string, url?: string) =>
      db
        .prepare(
          "UPDATE source_jobs SET state=?,url=?,until_ms=? WHERE key=? AND attempts=? AND state='running'",
        )
        .run(state, url ?? null, now() + 900000, key, attempt);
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
        await eligible();
        await ownership();
        signal.throwIfAborted();
      };
      await authorize();
      const engine = chat(
        route(c.provider ?? "command-code", c.model),
        secret(env, "HEXYBOT_MODEL_KEY"),
        request,
      );
      const { url, tree } = await publish({
        repo: c.repo,
        taskId: key.slice(0, 32),
        recordCommit: owner?.receipt,
        goal,
        base: task.parent?.sha ?? repo.head,
        paths: scope.paths,
        contextPaths: scope.contextPaths,
        revisions: scope.revisions,
        check: scope.check,
        image: scope.image,
        buildPaths: scope.buildPaths,
        regression: scope.regression,
        repairBaseline: action === "repair",
        parent: task.parent && {
          ...task.parent,
          takeover: async () => {
            ok(current());
          },
        },
        token: secret(env, "HEXYBOT_SOURCE_WRITE"),
        engine: owner ? interruptible(engine, authorize) : engine,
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
          summary.push({ ...item, ...(decision ?? { action: "verification-blocked" }), url });
        }
      } else if (feed.report && binding?.writeEnv) {
        try {
          await authorize();
          await feed.report(issue, `Verified draft ready for QA: ${url}`);
        } catch {
          summary.push({ ...item, ...(decision ?? { action: "report-failed" }), url });
        }
      }
    } catch {
      finish("failed");
      summary.push({ ...item, ...(decision ?? { action: "blocked" }) });
    }
  }
  return summary;
}
