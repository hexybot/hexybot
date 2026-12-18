import type { DatabaseSync } from "node:sqlite";
import { id, string } from "../connectors/http.ts";
import { digest } from "../core.ts";
import { object, requireValue as ok, positiveId } from "../github/rest.ts";
import type { github } from "./github.ts";
import type { Task } from "./select.ts";

export type Coordination = {
  notifyEnv?: string;
  mode?: "observe" | "enforce";
  graceMinutes?: number;
  idleHours?: number;
  tickets?: Record<
    string,
    Record<
      string,
      {
        alias?: string;
        claim?: string;
        branch?: string;
        pull?: number;
        handoff?: string;
        stop?: boolean;
      }
    >
  >;
};
type State = {
  revision: string;
  since: number;
  weakUntil?: number;
  held?: boolean;
  generation?: number;
  evidence?: string;
  changed: number;
  asked?: boolean;
  pulls: number[];
  expected?: string;
  target?: string;
  observedTarget?: string;
  seenBranch?: boolean;
  verified?: string;
  failed?: string;
  policy?: string;
  failures?: number;
  next: number;
  reason: string;
};
export type Decision = { action: string; nextCheck?: number; handoff?: string; reason?: string };
const interval = 900000;

export function setup(db: DatabaseSync, config: Coordination) {
  ok(config && [undefined, "observe", "enforce"].includes(config.mode));
  object(config);
  for (const group of Object.values(object(config.tickets ?? {}))) {
    for (const rule of Object.values(object(group))) {
      const r = object(rule);
      if (r.alias !== undefined) id(r.alias);
      if (r.claim !== undefined) id(r.claim);
      if (r.branch !== undefined) string(r.branch);
      if (r.pull !== undefined) ok(positiveId(r.pull));
      if (r.stop !== undefined) ok(typeof r.stop === "boolean");
      if (r.handoff !== undefined) ok(/^[a-f0-9]{64}$/.test(string(r.handoff)));
    }
  }
  const grace = config.graceMinutes ?? 15,
    idle = config.idleHours ?? 24;
  ok(Number.isInteger(grace) && grace >= 0 && grace <= 1440 && positiveId(idle) && idle <= 720);
  db.exec(`CREATE TABLE IF NOT EXISTS ownership(
    key TEXT PRIMARY KEY, namespace TEXT, version INTEGER, data TEXT)`);
}

// Reset eligibility without losing a confirmed hold or a branch receipt.
export function revokeMissing(db: DatabaseSync, namespace: string, live: Set<string>) {
  for (const row of db.prepare("SELECT key,data FROM ownership WHERE namespace=?").all(namespace)) {
    if (live.has(String(row.key))) continue;
    const s: State = JSON.parse(String(row.data));
    if (!s.revision) continue;
    s.revision = "";
    s.reason = "inactive";
    s.next = 0;
    db.prepare("UPDATE ownership SET data=?,version=version+1 WHERE key=? AND data=?").run(
      JSON.stringify(s),
      String(row.key),
      String(row.data),
    );
  }
}

function sha(value: unknown) {
  ok(typeof value === "string" && /^[a-f0-9]{40}$/.test(value));
  return value;
}
export function guard(
  db: DatabaseSync,
  api: ReturnType<typeof github>,
  config: Coordination,
  ctx: {
    key: string;
    namespace: string;
    repoId: number;
    task: Task;
    scope: { paths: string[] };
    now: () => number;
    scheduled?: boolean;
    initialRead: (path: string) => Promise<unknown>;
    current: () => boolean;
    probe?: () => Promise<boolean>;
    published?: string;
  },
) {
  const { key, namespace, task, scope, repoId } = ctx;
  const rules = config.tickets?.[task.source];
  const link = rules && Object.hasOwn(rules, task.id) ? rules[task.id] : undefined;
  const policy = digest([config, scope]);
  const alias = id(link?.alias ?? task.identifier ?? task.id);
  const match = new RegExp(`(?:^|[^a-z0-9])${alias}(?![a-z0-9])`, "i");
  const own = `hexybot/draft-${key.slice(0, 32)}`;
  const read = () => db.prepare("SELECT version,data FROM ownership WHERE key=?").get(key);
  let version = Number(read()?.version ?? 0);
  function save(s: State) {
    ok(ctx.current());
    ok(
      db
        .prepare(`INSERT INTO ownership VALUES(?,?,1,?)
      ON CONFLICT(key) DO UPDATE SET version=version+1,data=excluded.data WHERE version=?`)
        .run(key, namespace, JSON.stringify(s), version).changes,
    );
    version++;
  }
  function receipt(commit: string) {
    const row = read();
    ok(row && row.version === version);
    const s: State = JSON.parse(String(row.data));
    s.expected = sha(commit);
    save(s);
  }

  async function inspect(
    target: { head: string; branch: string },
    preflight = false,
  ): Promise<Decision | undefined> {
    const now = ctx.now();
    const row = read();
    ok((row?.version ?? 0) === version && ctx.current());
    const s: State = row
      ? JSON.parse(String(row.data))
      : { revision: task.revision, since: now, changed: now, pulls: [], next: 0, reason: "new" };
    if (
      preflight &&
      ctx.scheduled &&
      s.policy === policy &&
      s.target === target.head &&
      s.revision === task.revision &&
      s.next > now
    )
      return {
        action:
          s.reason === "target-probe-passed"
            ? "resolved"
            : s.reason === "read-failed"
              ? "ownership-unavailable"
              : "watching",
        reason: s.reason,
        nextCheck: s.next,
      };
    s.policy = policy;
    if (s.revision !== task.revision) {
      s.generation = (s.generation ?? 0) + 1;
      s.since = now;
      s.changed = now;
      s.asked = false;
      s.revision = task.revision;
      s.weakUntil = undefined;
      s.verified = undefined;
    }
    function wait(action: string, reason: string, next: number, handoff?: string) {
      s.reason = reason;
      s.next = next;
      save(s);
      return { action, reason, nextCheck: next || undefined, handoff };
    }
    if (link?.stop) {
      s.revision = "";
      return wait("stopped", "owner-stop", 0);
    }
    if (task.action === "assigned-elsewhere") {
      s.held = true;
      const stale = now - s.changed >= (config.idleHours ?? 24) * 3600000;
      const ask = stale && !s.asked;
      if (ask) s.asked = true;
      return wait(
        ask ? "needs-owner" : "watching",
        "assigned-elsewhere",
        now + (stale ? 86400000 : interval),
      );
    }
    const active: string[] = [];
    let weak = false,
      merged = false,
      edited = false;
    if (link?.claim) active.push(`claim:${id(link.claim)}`);
    try {
      const get = preflight ? ctx.initialRead : api.get;
      const branches = await get("/branches?per_page=100");
      const pulls = await get("/pulls?state=open&per_page=100");
      ok(
        Array.isArray(branches) &&
          Array.isArray(pulls) &&
          branches.length <= 1000 &&
          pulls.length <= 1000,
      );
      const tracked = new Set(s.pulls);
      if (link?.pull !== undefined) {
        ok(positiveId(link.pull));
        tracked.add(link.pull);
      }
      const open = new Set<number>();
      const refs = new Set<string>();
      for (const raw of pulls) {
        const p = object(raw),
          h = object(p.head),
          ref = string(h.ref);
        ok(positiveId(p.number) && p.state === "open");
        const origin = h.repo === null ? null : object(h.repo).id;
        ok(origin === null || positiveId(origin));
        const local = origin === repoId;
        if (local && ref === own) {
          if (
            sha(h.sha) !== s.expected ||
            (ctx.published && !ctx.published.endsWith(`/${p.number}`))
          )
            edited = true;
          continue;
        }
        if (tracked.has(p.number) || (local && (ref === link?.branch || match.test(ref)))) {
          tracked.add(p.number);
          open.add(p.number);
          if (local) refs.add(ref);
          active.push(`pr:${p.number}:${sha(h.sha)}:${string(object(p.base).ref)}`);
        } else if (match.test(ref) || (typeof p.title === "string" && match.test(p.title)))
          weak = true;
      }
      ok(tracked.size <= 20);
      for (const n of tracked) {
        if (open.has(n)) continue;
        const p = object(await api.get(`/pulls/${n}`));
        ok(p.number === n && p.state === "closed" && typeof p.merged === "boolean");
        if (p.merged && object(p.base).ref === target.branch) merged = true;
      }
      s.pulls = [...tracked].sort((a, b) => a - b);
      let foundOwn = false;
      for (const raw of branches) {
        const b = object(raw),
          name = string(b.name),
          head = sha(object(b.commit).sha);
        if (name === own) {
          foundOwn = true;
          if (head !== s.expected) edited = true;
          continue;
        }
        if (name === target.branch || refs.has(name) || head === target.head) continue;
        if (name === link?.branch) active.push(`branch:${head}`);
        else if (match.test(name)) {
          weak = true;
          const diff = object(await api.get(`/compare/${target.head}...${head}`));
          ok(Array.isArray(diff.files) && diff.files.length < 300);
          if (
            diff.files.some((raw) => {
              const f = object(raw);
              return (
                scope.paths.includes(string(f.filename)) ||
                (typeof f.previous_filename === "string" &&
                  scope.paths.includes(f.previous_filename))
              );
            })
          )
            active.push(`overlap:${head}`);
        }
      }
      if (foundOwn && s.expected) s.seenBranch = true;
      if ((ctx.published || s.seenBranch) && s.expected && !foundOwn) edited = true;
      if (edited) active.push("draft-changed");
      s.failures = 0;
      const evidence = digest([active.sort(), s.pulls, merged]);
      if (evidence !== s.evidence || (s.target && s.target !== target.head))
        s.generation = (s.generation ?? 0) + 1;
      if (evidence !== s.evidence) {
        s.changed = now;
        s.evidence = evidence;
        s.asked = false;
      }
      const targetChanged = !!s.observedTarget && s.observedTarget !== target.head;
      s.target = target.head;
      const token = digest([
        key,
        task.revision,
        target,
        scope,
        evidence,
        s.since,
        s.generation,
        alias,
        link?.branch,
        link?.pull,
      ]);
      if (active.length || s.pulls.length) s.held = true;
      const grace = s.since + (config.graceMinutes ?? 15) * 60000;
      if (
        !active.length &&
        (merged || targetChanged || s.verified) &&
        ctx.probe &&
        config.mode !== "observe"
      ) {
        const proof = digest([target, scope, task.revision]);
        if (s.verified !== proof && s.failed !== proof) {
          const passed = await ctx.probe();
          const fresh = await api.identity();
          ok(fresh.head === target.head && fresh.branch === target.branch);
          if (passed) {
            s.verified = proof;
            s.held = true;
          } else s.failed = proof;
        }
        if (s.verified === proof) return wait("resolved", "target-probe-passed", now + 86400000);
      }
      if (!active.length || !s.observedTarget) s.observedTarget = target.head;
      if (s.held && (edited || link?.handoff !== token)) {
        const stale = !active.length || now - s.changed >= (config.idleHours ?? 24) * 3600000;
        const ask = stale && !s.asked;
        if (ask) s.asked = true;
        return wait(
          ask ? "needs-owner" : "watching",
          edited
            ? "draft-changed"
            : active.length
              ? "active-work"
              : merged
                ? "merged-unverified"
                : "handoff-required",
          now + (stale ? 86400000 : interval),
          edited ? undefined : token,
        );
      }
      if (now < grace && link?.handoff !== token)
        return wait("waiting-grace", "new-trigger", grace, token);
      if (weak && !s.held) {
        s.weakUntil ??= now + interval;
        if (now < s.weakUntil) return wait("checking-overlap", "possible-match", s.weakUntil);
      }
      if (config.mode === "observe") return wait("would-draft", "observation", now + interval);
      if (s.reason !== "clear" || row?.data !== JSON.stringify(s)) {
        s.reason = "clear";
        s.next = 0;
        save(s);
      } else ok(read()?.version === version);
      return undefined;
    } catch {
      s.target = target.head;
      s.failures = (s.failures ?? 0) + 1;
      return wait(
        "ownership-unavailable",
        "read-failed",
        now + Math.min(86400000, interval * 2 ** Math.min(7, s.failures - 1)),
      );
    }
  }
  return { inspect, receipt };
}
