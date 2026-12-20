import type { DatabaseSync } from "node:sqlite";
import { acceptanceCriteria } from "../automation/workflows.ts";
import { codex, vault } from "../codex.ts";
import { https, id, secret, send } from "../connectors/http.ts";
import { digest } from "../core.ts";
import { draft } from "../drafts/index.ts";
import { verify } from "../drafts/sandbox.ts";
import {
  type DraftOutcome,
  newTestPath,
  RepeatedCandidate,
  targetPasses,
} from "../drafts/workflow.ts";
import { follow } from "../follow.ts";
import { object, requireValue as ok, positiveId, Rest } from "../github/rest.ts";
import { interruptible } from "../github/work.ts";
import { repairPull, UncertainRepair } from "../inbox-repair.ts";
import { chat, defaults, route } from "../review.ts";
import type { Acceptance } from "../team-chat.ts";
import { cancelBinding, cancellations } from "./cancellation.ts";
import {
  confirmedMerge,
  mergeVerified,
  type PnpmAdvance,
  returnToDraft,
  type WorkflowAdvance,
  workflowAdvance,
} from "./completion.ts";
import { formatEngine } from "./format.ts";
import { github, type Repository } from "./github.ts";
import { type Mirror, mirrorClaims } from "./mirrors.ts";
import { type Coordination, type Decision, guard, revokeMissing, setup } from "./ownership.ts";
import { promote, promotionSuites } from "./promotion.ts";
import type { CiRule, Task } from "./select.ts";
import {
  MissingCommentReceipt,
  type TrackerUpdate,
  trackerText,
  updateStatus,
  verificationEvidence,
} from "./status.ts";
import { type Tracker, tracker } from "./trackers.ts";
import {
  type Suite,
  suiteExecution,
  validateSuites,
  verifiedSuites,
  verifyPull,
} from "./verification.ts";

type Scope = {
  criteria?: ReturnType<typeof acceptanceCriteria>;
  newTests?: string[];
  largeTargets?: boolean;
  requireTarget?: boolean;
  buildPaths?: string[];
  contextPaths?: string[];
  revisions?: number;
  paths: string[];
  check: string[];
  image: string;
  regression?: string[];
};
export type Policy = Repository & {
  workflowAdvance?: WorkflowAdvance;
  pnpmAdvance?: PnpmAdvance;
  promoteDrafts?: string[];
  requestReview?: string[];
  planReviewCommand?: string;
  planReviewMarker?: true;
  repairs?: Record<
    string,
    {
      author: number;
      owners: number[];
      reviewers: number[];
      reviewMention?: number;
      checks: { app: number; name: string }[];
      workflow?: number;
      rounds: number;
    }
  >;
  paused?: boolean;
  installation?: string;
  coordination?: Coordination;
  verification?: Suite[];
  trackers?: Record<string, Tracker>;
  maintenance?: ("secrets" | "scanning" | "dependencies" | "ci" | "updates")[];
  hours?: number;
  ciWorkflows?: CiRule[];
  pullOwners?: number[];
  drafts?: Record<string, Scope>;
  mirrors?: Mirror[];
  ticketDrafts?: Record<string, Record<string, Scope>>;
  provider?: string;
  model?: string;
  notifyEnv?: string;
  reminderHours?: number;
  maxAttempts?: number;
  dailyLimit?: number | "unlimited";
};
type Feed = {
  list: (issue?: string, onIncomplete?: (issue: string) => void) => Promise<Task[]>;
  report?: (issue: string, body: string) => Promise<void>;
};
type Options = {
  acceptance?: (ticket: Acceptance) => boolean;
  env: NodeJS.ProcessEnv;
  request: typeof fetch;
  current: () => boolean;
  publish?: typeof draft;
  probe?: typeof targetPasses;
  now?: () => number;
  scheduled?: boolean;
};
export async function reconcile(
  c: Policy,
  db: DatabaseSync,
  {
    env,
    request,
    current,
    acceptance,
    publish = draft,
    probe = targetPasses,
    scheduled,
    now = Date.now,
  }: Options,
) {
  if (c.paused === true) return [{ source: "worker", action: "paused" }];
  const installation = digest([
    c.repoId,
    c.repo,
    c.installation === undefined ? null : id(c.installation),
  ]);
  db.exec(
    "CREATE TABLE IF NOT EXISTS source_installation(singleton INTEGER PRIMARY KEY CHECK(singleton=1), identity TEXT NOT NULL)",
  );
  const bound = () =>
    db.prepare("SELECT identity FROM source_installation WHERE singleton=1").get()?.identity;
  const existing = bound();
  ok(existing === undefined || existing === installation);
  const coordination = c.coordination ?? {};
  setup(db, coordination);
  const namespace = (source: string) => {
    const b = c.trackers?.[source];
    return digest([c.repoId, c.repo, source, b?.tenant, b?.scope, b?.project, b?.endpoint]);
  };
  const taskKey = (t: Pick<Task, "source" | "id" | "revision">) => {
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
  if (existing === undefined) {
    ok(current());
    db.prepare("INSERT OR IGNORE INTO source_installation VALUES(1,?)").run(installation);
    ok(bound() === installation);
  }
  // Share list reads within discovery only. Write gates always fetch fresh data.
  const pages = new Map<string, Promise<unknown>>();
  const initialRead = (path: string) => {
    const response = pages.get(path) ?? api.get(path);
    pages.set(path, response);
    return response;
  };
  const feeds = new Map<string, Feed>();
  const reserved = ["ci", "pullCi", "updates", "secrets", "scanning", "dependencies"];
  const reminder = c.reminderHours;
  if (reminder !== undefined) ok(Number.isInteger(reminder) && reminder >= 1 && reminder <= 720);
  const max = c.maxAttempts ?? 3;
  ok(Number.isInteger(max) && max > 0 && max <= 5);
  const daily = c.dailyLimit ?? 6;
  ok(daily === "unlimited" || (Number.isInteger(daily) && daily > 0 && daily <= 100));
  const limit = daily === "unlimited" ? Number.POSITIVE_INFINITY : daily;
  if (c.planReviewMarker !== undefined)
    ok(c.planReviewMarker === true && c.planReviewCommand !== undefined);
  if (c.planReviewCommand !== undefined) {
    const name = id(c.planReviewCommand);
    const target = c.trackers?.[name];
    ok(
      typeof name === "string" &&
        target?.kind === "itsaplan" &&
        target.mergeController === "github" &&
        Array.isArray(c.requestReview) &&
        c.requestReview.includes(name) &&
        c.repairs?.[name]?.reviewMention === undefined,
    );
  }
  for (const [name, config] of Object.entries(c.trackers ?? {})) {
    ok(!reserved.includes(id(name)));
    const rule = c.repairs?.[name];
    const explicit = Array.isArray(c.requestReview) && c.requestReview.includes(name);
    if (config.reviewOnReady !== undefined) {
      ok(config.reviewOnReady === true && config.mergeController === "github" && !explicit);
    }
    if (rule?.reviewMention !== undefined) {
      const id = rule.reviewMention;
      ok(
        explicit &&
          positiveId(id) &&
          id !== rule.author &&
          (rule.reviewers.includes(id) || rule.owners.includes(id)),
      );
    }
    if (config.offlineDraftCheck !== undefined) {
      const gate = c.verification?.[0];
      ok(
        config.offlineDraftCheck === true &&
          config.mergeController === "github" &&
          c.verification?.length === 1 &&
          gate &&
          gate.deferSkippedDraftRun === true &&
          !gate.dispatch,
      );
    }
    if (config.doneState !== undefined || config.mergeController !== undefined) {
      ok(
        config.doneState &&
          (config.mergeController === "github" || config.mergeController === "worker") &&
          repo.private &&
          c.verification?.length &&
          c.verification.every((s) => s.evidence === true) &&
          (explicit || config.reviewOnReady === true) &&
          Array.isArray(c.promoteDrafts) &&
          c.promoteDrafts.includes(name) &&
          rule &&
          positiveId(rule.author) &&
          rule.author === config.cancelAuthor &&
          Array.isArray(rule.reviewers) &&
          rule.reviewers.length &&
          rule.reviewers.every((id) => positiveId(id) && id !== rule.author) &&
          positiveId(rule.workflow) &&
          Array.isArray(rule.checks) &&
          rule.checks.length &&
          rule.checks.every((check) => positiveId(check.app)) &&
          positiveId(rule.rounds) &&
          rule.rounds <= 3,
      );
      validateSuites(c.verification);
      promotionSuites(
        c.verification,
        rule.workflow,
        rule.checks.map((check) => check.name),
        true,
      );
    }
    if (config.qaState !== undefined) ok(c.verification?.length);
    feeds.set(name, {
      list: (issue, onIncomplete) =>
        tracker(name, config, env, request, true).list(issue, onIncomplete),
      report: (issue, body) => tracker(name, config, env, request).report(issue, body),
    });
  }
  for (const name of c.maintenance ?? []) {
    ok(reserved.includes(name));
    feeds.set(name, {
      list: () =>
        name === "ci"
          ? api.ci(c.hours ?? 12, now(), c.ciWorkflows)
          : name === "updates"
            ? api.updates(now())
            : api.alerts(name),
    });
  }
  if (c.pullOwners)
    feeds.set("pullCi", { list: () => api.updates(now(), c.pullOwners, c.hours ?? 12) });
  db.exec(`CREATE TABLE IF NOT EXISTS maintenance_watch(key TEXT PRIMARY KEY,repo INTEGER,source TEXT,issue TEXT,policy TEXT);
 CREATE TABLE IF NOT EXISTS incident_receipts(key TEXT PRIMARY KEY, sent INTEGER, generation INTEGER);
 CREATE TABLE IF NOT EXISTS deliveries(key TEXT PRIMARY KEY,tries INTEGER,until_ms INTEGER);
 CREATE TABLE IF NOT EXISTS label_watch(key TEXT PRIMARY KEY,source TEXT,issue TEXT,head TEXT,binding TEXT);
 CREATE TABLE IF NOT EXISTS merge_intents(key TEXT PRIMARY KEY,receipt TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS completion_writes(key TEXT PRIMARY KEY,proof TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS format_heads(key TEXT PRIMARY KEY, policy TEXT, head TEXT);
 CREATE TABLE IF NOT EXISTS repair_sources(key TEXT PRIMARY KEY,head TEXT,base TEXT,binding TEXT);
 CREATE TABLE IF NOT EXISTS published_trees(key TEXT PRIMARY KEY, tree TEXT, revision TEXT, reported INTEGER DEFAULT 0);
 CREATE TABLE IF NOT EXISTS source_paths(path TEXT PRIMARY KEY, job TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS source_jobs (
 key TEXT PRIMARY KEY, attempts INTEGER DEFAULT 0, state TEXT, until_ms INTEGER, url TEXT);
 CREATE TABLE IF NOT EXISTS source_budget (repo INTEGER, day INTEGER, count INTEGER, PRIMARY KEY(repo,day));`);
  const summary: (Decision & {
    source: string;
    id?: string;
    url?: string;
    draftOutcome?: DraftOutcome;
  })[] = [];
  const claim = mirrorClaims(db, c.trackers ?? {}, c.mirrors ?? [], (source, id) =>
    taskKey({ source, id, revision: "" }),
  );
  const advanceFor = (key: string, head: string) => {
    const pin = c.workflowAdvance;
    if (!pin || pin.head === head) return pin;
    if (
      !pin.formatRepair ||
      !db
        .prepare("SELECT 1 FROM format_heads WHERE key=? AND policy=? AND head=?")
        .get(key, digest(pin), head)
    )
      return;
    return { ...pin, head };
  };
  const history = (pin: WorkflowAdvance, base: string) => ({
    previous: [
      base,
      ...(pin.via ?? []),
      ...(c.pnpmAdvance
        ? [
            pin.next,
            c.pnpmAdvance.next,
            ...(c.pnpmAdvance.sourceCommits ?? []),
            ...(c.pnpmAdvance.disjointCommits ?? []),
          ].slice(0, -1)
        : []),
    ],
    requireCurrentGate: c.pnpmAdvance !== undefined,
    path: pin.path,
  });
  const readMerge = async (key: string, url: string, binding: Tracker) => {
    const pr = Number(url.split("/").at(-1));
    ok(positiveId(pr) && url === "https://github.com/" + c.repo + "/pull/" + pr);
    const row = db
      .prepare(
        "SELECT * FROM merge_intents JOIN repair_sources USING(key) JOIN published_trees USING(key) WHERE key=?",
      )
      .get(key);
    ok(
      row &&
        typeof row.head === "string" &&
        typeof row.base === "string" &&
        typeof row.tree === "string" &&
        positiveId(binding.cancelAuthor),
    );
    const { head, tree, receipt } = row;
    const pin = advanceFor(key, head);
    const advanced =
      pin?.head === head && binding.mergeController === "github"
        ? await workflowAdvance(pin, { head, tree, base: row.base }, api.get, c.pnpmAdvance)
        : undefined;
    const base = advanced?.base ?? row.base;
    const merged = await confirmedMerge(
      {
        ...c,
        pr,
        sha: head,
        base,
        tree: advanced?.tree ?? tree,
        branch: repo.branch,
        key,
        author: binding.cancelAuthor,
      },
      api.get,
      repo.head,
    );
    return {
      head,
      base,
      tree,
      receipt,
      merged,
      verifiedAdvance:
        advanced && c.workflowAdvance
          ? {
              head,
              ...history(c.workflowAdvance, String(row.base)),
              next: base,
            }
          : undefined,
      proof: digest([key, binding, url, head, base, tree, receipt, merged]),
    };
  };
  db.exec(`CREATE TABLE IF NOT EXISTS qa_requests(
     key TEXT PRIMARY KEY, organization TEXT, team TEXT, project TEXT, issue TEXT, scopeHash TEXT, build TEXT)`);
  const finishCompletion = (key: string, url: string) => {
    ok(
      current() &&
        db
          .prepare(
            "UPDATE source_jobs SET state='completed' WHERE key=? AND state='published' AND url=?",
          )
          .run(key, url).changes,
    );
  };
  const tasks: Task[] = [];
  for (const [source, feed] of feeds) {
    try {
      const blocked = new Set<string>();
      const list = await feed.list(undefined, (id) => blocked.add(id));
      const live = new Set(list.map(taskKey));
      for (const id of blocked) {
        live.add(taskKey({ source, id, revision: "" }));
        summary.push({ source, id, action: "history-incomplete" });
      }
      ok(current());
      if (!reserved.includes(source)) revokeMissing(db, namespace(source), live);
      const binding = c.trackers?.[source];
      if (binding?.cancelAuthor && coordination.mode === "enforce" && repo.private) {
        const active = new Set([...blocked, ...list.map((t) => t.id)]);
        // Done removes an issue from intake. Recover a lost handoff response
        // with read-only evidence, without repeating the Linear mutation.
        if (binding.doneState) {
          for (const row of db
            .prepare(`SELECT w.issue, w.key, s.url, h.proof
            FROM completion_writes h JOIN label_watch w USING(key) JOIN source_jobs s USING(key)
            WHERE w.source=? AND s.state='published'`)
            .all(source)) {
            const issue = String(row.issue);
            if (active.has(issue)) continue;
            active.add(issue);
            const key = taskKey({ source, id: issue, revision: "" });
            const url = String(row.url);
            try {
              ok(key === row.key && !coordination.tickets?.[source]?.[issue]?.stop);
              await tracker(source, binding, env, request).confirmDone(issue);
              ok((await readMerge(key, url, binding)).proof === row.proof);
              finishCompletion(key, url);
              summary.push({ source, id: issue, url, action: "completed" });
            } catch {
              summary.push({ source, id: issue, action: "completion-blocked" });
            }
          }
        }
        summary.push(
          ...(await cancellations(
            db,
            api,
            c.repo,
            c.repoId,
            repo.branch,
            source,
            binding,
            active,
            env,
            request,
            current,
          )),
        );
      }
      tasks.push(...list);
    } catch {
      summary.push({ source, action: "unavailable-or-incomplete" });
    }
  }
  // A repair can remove its own discovery signal. Continue watching the
  // published tree independently, without storing a ticket body or model input.
  const watchPolicy = (name: string) =>
    digest([
      c.repo,
      c.repoId,
      repo.branch,
      repo.private,
      c.verification?.map(suiteExecution),
      c.drafts?.[name],
    ]);
  const observed = new Set(tasks.map(taskKey));
  const watches = new Set<string>();
  if (c.verification)
    for (const row of db
      .prepare(
        `SELECT w.*,t.revision FROM maintenance_watch w JOIN published_trees t ON w.key=t.key WHERE repo=?`,
      )
      .all(c.repoId)) {
      const source = String(row.source);
      if (!reserved.includes(source) || !feeds.has(source) || row.policy !== watchPolicy(source))
        continue;
      const task = {
        source,
        id: String(row.issue),
        revision: String(row.revision),
        priority: 5,
        action: "watch",
      };
      ok(taskKey(task) === row.key);
      watches.add(row.key);
      if (!observed.has(row.key)) tasks.push(task);
    }
  let ran = false;
  for (const task of tasks.sort((a, b) => a.priority - b.priority)) {
    const { source, id: issue, action, goal } = task;
    const item = { source, id: issue };
    const feed = feeds.get(source);
    ok(feed);
    const external = !reserved.includes(source);
    let scope = c.drafts && Object.hasOwn(c.drafts, source) ? c.drafts[source] : undefined;
    const tickets =
      external && c.ticketDrafts && Object.hasOwn(c.ticketDrafts, source)
        ? c.ticketDrafts[source]
        : undefined;
    if (tickets && Object.hasOwn(tickets, issue)) scope = tickets[issue];
    if (scope?.criteria !== undefined || scope?.newTests !== undefined) {
      try {
        ok(external && repo.private);
        const criteria = acceptanceCriteria(scope.criteria);
        ok(criteria.length);
        if (scope.newTests !== undefined) {
          ok(
            Array.isArray(scope.newTests) &&
              scope.newTests.length > 0 &&
              new Set(scope.newTests).size === scope.newTests.length &&
              scope.newTests.every((path) => scope?.paths.includes(path) && newTestPath(path)),
          );
        }
      } catch {
        summary.push({ ...item, action: "invalid-acceptance-policy" });
        continue;
      }
    }
    if (scope?.requireTarget !== undefined) {
      ok(typeof scope.requireTarget === "boolean" && external);
      if (scope.requireTarget) {
        ok(scope.paths.length === 1);
        const targets = goal?.split(/\r?\n/).filter((line) => /^\s*target\s*:/i.test(line));
        if (targets?.length !== 1 || targets[0] !== `Target: ${scope.paths[0]}`) scope = undefined;
      }
    }
    const binding = c.trackers?.[source];
    const security = source === "dependencies" || source === "scanning";
    const restricted = security && !repo.private;
    const unscoped = !scope && goal && (security || source === "updates");
    const notify = (!goal || restricted || unscoped) && c.notifyEnv;
    const incident = notify && (security || source === "secrets" || source === "updates");
    const primary = taskKey(task);
    const receiptKey = unscoped || restricted ? digest([primary, "private-review"]) : primary;
    const receipt = incident
      ? db.prepare("SELECT sent,generation FROM incident_receipts WHERE key=?").get(receiptKey)
      : undefined;
    const generation = receipt
      ? Number(receipt.generation) +
        (reminder !== undefined && now() >= Number(receipt.sent) + reminder * 3600000 ? 1 : 0)
      : 0;
    const key = incident ? (generation ? digest([receiptKey, generation]) : receiptKey) : primary;
    const previous = db.prepare("SELECT * FROM source_jobs WHERE key=?").get(key);
    if (previous?.state === "cancelled" || previous?.state === "completed") {
      summary.push({ ...item, action: previous.state });
      continue;
    }
    let decision: Decision | undefined;
    const eligible = async () => {
      ok(current() && feed);
      const matches = (await feed.list(issue)).filter((t) => t.id === issue);
      ok(matches.length === 1 && digest(matches[0]) === digest(task) && current());
    };
    function unconfirmedStatus(error: unknown, qaHeld = false) {
      const reason =
        error instanceof MissingCommentReceipt
          ? qaHeld
            ? "qa-held-missing-comment-receipt"
            : "missing-comment-receipt"
          : undefined;
      summary.push({ ...item, action: "status-unconfirmed", reason });
    }
    const assigned = action === "assigned-elsewhere";
    let reserveMirror: (() => boolean) | undefined;
    if (external && binding && c.mirrors?.length) {
      let owns: boolean | "conflict" | (() => boolean);
      try {
        owns = await claim(
          source,
          issue,
          async (pair) => {
            const name = binding.kind === "linear" ? pair.plan : pair.linear;
            const original = c.trackers?.[name];
            ok(original);
            return tracker(name, original, env, request).occupied(
              binding.kind === "linear" ? pair.ticket : pair.issue,
            );
          },
          current,
          coordination.mode,
        );
      } catch {
        summary.push({ ...item, action: "ownership-unavailable" });
        continue;
      }
      if (typeof owns === "function") reserveMirror = owns;
      if (owns === "conflict") {
        summary.push({ ...item, action: "mirror-conflict" });
        continue;
      }
      if (!owns) {
        summary.push({ ...item, action: "duplicate" });
        if (coordination.mode === "enforce" && binding.statusComment && !assigned && goal) {
          const body =
            "HexyBot · Linked work is tracked on the other issue. No second draft will start here.";
          try {
            await updateStatus(
              db,
              digest([key, binding.kind]),
              body,
              now(),
              eligible,
              async (comment) => {
                ok(current());
                return tracker(source, binding, env, request).status(issue, body, comment);
              },
            );
          } catch (error) {
            unconfirmedStatus(error);
          }
        }
        continue;
      }
    }
    if (assigned && !scope) continue;
    const regression = scope?.regression;
    const largeTargets = scope?.largeTargets;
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
                      buildPaths: scope.buildPaths?.filter(
                        (path) => !scope.newTests?.includes(path),
                      ),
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
    const rules = c.repairs?.[source];
    let verifiedAdvance: Awaited<ReturnType<typeof readMerge>>["verifiedAdvance"];
    const bindingHash = () => digest([task, scope, binding, rules, c.provider, c.model]);
    const intentHash = (url: string, head: string, base: string, tree: string) =>
      digest([bindingHash(), url, head, base, tree, c.verification, repo.branch]);
    if (
      binding?.doneState &&
      rules &&
      owner &&
      previous?.state === "published" &&
      coordination.mode === "enforce" &&
      db.prepare("SELECT key FROM merge_intents WHERE key=?").get(key)
    ) {
      const url = String(previous.url);
      try {
        const pr = Number(url.split("/").at(-1));
        ok(positiveId(pr) && url === "https://github.com/" + c.repo + "/pull/" + pr);
        const pull = object(await api.get("/pulls/" + pr));
        if (pull.merged === true) {
          const row = await readMerge(key, url, binding);
          ok(
            row.receipt === intentHash(url, row.head, row.base, row.tree) &&
              !coordination.tickets?.[source]?.[issue]?.stop,
          );
          const { merged } = row;
          if (binding.mergeController === "github") {
            ok(
              c.verification &&
                (await verifiedSuites(c.verification, {
                  db,
                  repo: c,
                  api,
                  pr,
                  tree: row.tree,
                  env,
                  request,
                  authorize: eligible,
                  verifiedAdvance: row.verifiedAdvance,
                  merged: { sha: row.head, base: row.base, commit: merged },
                })),
            );
          }
          const accepted = () => {
            if (!binding.chatQA) return true;
            ok(binding.scope && task.scopeHash && repo.private && acceptance);
            return acceptance({
              organization: binding.tenant,
              team: binding.scope,
              project: binding.project,
              issue,
              build: merged,
              scopeHash: task.scopeHash,
            });
          };
          if (!accepted()) {
            ok(current() && binding.scope && task.scopeHash);
            await eligible();
            db.prepare("INSERT OR REPLACE INTO qa_requests VALUES(?,?,?,?,?,?,?)").run(
              key,
              binding.tenant,
              binding.scope,
              binding.project,
              issue,
              task.scopeHash,
              merged,
            );

            summary.push({ ...item, url, action: "awaiting-qa" });
            continue;
          }
          const client = tracker(source, binding, env, request);
          const body = "HexyBot · Verified and merged " + url + " at " + merged + ".";
          await updateStatus(db, digest([key, binding.kind]), body, now(), eligible, (comment) =>
            client.status(issue, body, comment),
          );
          await client.handoff(issue, async () => {
            await eligible();
            ok(accepted());
            db.prepare("INSERT OR REPLACE INTO completion_writes VALUES(?,?)").run(key, row.proof);
          });
          finishCompletion(key, url);
          summary.push({ ...item, url, action: "completed" });
          continue;
        }
      } catch {
        summary.push({ ...item, url, action: "completion-blocked" });
        continue;
      }
    }
    if (owner) {
      try {
        await ownership(true);
      } catch {
        summary.push({ ...item, ...(decision ?? { action: "blocked" }) });
        continue;
      }
    }
    if (coordination.mode === "observe") {
      summary.push({ ...item, action: "observation-only" });
      continue;
    }
    if (external && previous?.state === "published" && !owner) {
      summary.push({ ...item, action: "verification-blocked" });
      continue;
    }
    let attempt = 0;
    async function status(event: TrackerUpdate, url?: string, evidence: string[] = []) {
      if (!binding?.statusComment || !owner) return false;
      try {
        if (url) {
          const prefix = `https://github.com/${c.repo}/pull/`;
          ok(url.startsWith(prefix) && /^[1-9]\d*$/.test(url.slice(prefix.length)));
        }
        const body =
          trackerText(event, url, evidence) +
          (event === "started" && attempt > 1 ? `\n\nRetrying · Attempt ${attempt} of ${max}` : "");
        await updateStatus(
          db,
          digest([key, binding.kind]),
          body,
          now(),
          async () => {
            secret(env, binding.writeEnv);
            await eligible();
            await ownership();
          },
          async (comment) => {
            ok(current());
            return tracker(source, binding, env, request).status(issue, body, comment);
          },
        );
        return true;
      } catch (error) {
        unconfirmedStatus(error, event === "passed" && !!binding.qaState);
        return false;
      }
    }
    async function deliver(url: string, verified: boolean, evidence: string[] = []) {
      if (!binding?.writeEnv || !feed?.report) return;
      const row = db.prepare("SELECT revision,reported FROM published_trees WHERE key=?").get(key);
      const event = verified ? "passed" : "draft";
      if (binding.statusComment) {
        ok(row?.revision === task.revision);
        // Leaving intake stops comment retries. Confirm the requested note first.
        const confirmed = await status(event, url, evidence);
        if (!confirmed || !binding.qaState) return;
      }
      if (row?.reported) return;
      ok(row?.revision === task.revision);
      await eligible();
      await ownership();
      const claimed = db
        .prepare(
          `INSERT INTO deliveries VALUES(?,1,?) ON CONFLICT(key) DO UPDATE SET tries=tries+1,until_ms=excluded.until_ms WHERE tries<? AND until_ms<=?`,
        )
        .run(key, now() + 60000, max, now());
      if (!claimed.changes) {
        summary.push({ ...item, action: "report-pending", url });
        return;
      }
      try {
        if (binding.qaState !== undefined) {
          ok(verified);
          await tracker(source, binding, env, request).handoff(issue, async () => {
            await eligible();
            await ownership();
          });
        } else await feed.report(issue, trackerText(event, url, evidence));
        db.prepare("UPDATE published_trees SET reported=1 WHERE key=?").run(key);
      } catch {
        db.prepare("UPDATE deliveries SET until_ms=? WHERE key=?").run(
          binding.kind === "itsaplan" ? Number.MAX_SAFE_INTEGER : now(),
          key,
        );
        summary.push({ ...item, action: "report-failed", url });
      }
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
        if (!external && watches.has(key)) {
          const fresh = await api.identity();
          ok(current() && fresh.private === repo.private && fresh.branch === repo.branch);
          return;
        }
        ok(
          feed &&
            current() &&
            (await feed.list(issue)).some((t) => digest(t) === digest(task)) &&
            current(),
        );
      };
      let evidence: string[] = [];
      const result = await verifyPull(c.verification, {
        verifiedAdvance,
        db,
        repo: c,
        api,
        pr: Number(url.split("/").at(-1)),
        tree: row.tree,
        env,
        request,
        authorize,
        onEvidence: (urls) => {
          evidence = urls;
        },
      }).catch(async (error) => {
        if (!decision) await status("unavailable", url);
        throw error;
      });
      summary.push({
        ...item,
        url,
        action: `verification-${result}`,
        ...(evidence.length ? { evidence } : {}),
      });
      if (binding?.doneState && result === "passed") await status("merging", url, evidence);
      else if (result === "passed") await deliver(url, true, evidence);
      else await status(result, url, evidence);
      if (result === "closed" || result === "merged")
        db.prepare("DELETE FROM maintenance_watch WHERE key=?").run(key);
    }
    const makeEngine = () =>
      c.provider === "codex"
        ? codex(
            c.model ?? defaults.codex,
            [
              vault(
                "local",
                secret(env, "HEXYBOT_SOURCE_CODEX_ACCOUNT"),
                secret(env, "HEXYBOT_CODEX_SECRET"),
              ),
            ],
            undefined,
            undefined,
            env,
          )
        : chat(
            route(c.provider ?? "command-code", c.model),
            secret(env, "HEXYBOT_MODEL_KEY"),
            request,
            undefined,
            env,
          );

    let untagged = false;
    const runDraft: typeof publish = async (options) => {
      if (!binding?.cancelAuthor) return publish(options);
      const trigger = tracker(source, binding, env, request);
      const controller = new AbortController();
      const signal = AbortSignal.any([options.signal, controller.signal]);
      let pending: Promise<void> | undefined;
      const timer = setInterval(() => {
        if (pending || signal.aborted) return;
        pending = trigger
          .untagged(issue)
          .then((removed) => {
            if (removed) untagged = true;
            if (removed || !current()) controller.abort();
          })
          .catch(() => controller.abort())
          .finally(() => {
            pending = undefined;
          });
      }, 30000);
      try {
        return await publish({ ...options, signal });
      } finally {
        clearInterval(timer);
        await pending;
      }
    };
    const day = Math.floor(now() / 86400000);
    async function repair(url: string) {
      if (
        !rules ||
        !scope ||
        !owner ||
        !binding ||
        !goal ||
        ran ||
        !repo.private ||
        coordination.mode !== "enforce"
      )
        return;
      const receipt = db
        .prepare("SELECT * FROM repair_sources JOIN published_trees USING(key) WHERE key=?")
        .get(key);
      if (!receipt) return;
      const { head, tree } = receipt;
      let base = receipt.base;
      const installation = Number(c.installation);
      const pr = Number(url.split("/").at(-1));
      ok(
        positiveId(pr) &&
          url === `https://github.com/${c.repo}/pull/${pr}` &&
          positiveId(installation) &&
          String(installation) === c.installation,
      );
      const readToken = secret(env, "HEXYBOT_SOURCE_READ");
      const { repoId } = c;
      const { branch } = repo;
      const { author, owners, reviewers, checks, rounds, workflow } = rules;
      ok(typeof head === "string" && typeof tree === "string");
      const pull = object(await api.get(`/pulls/${pr}`));
      if (
        pull.state !== "open" ||
        (pull.draft !== true && !(binding.doneState && pull.draft === false))
      )
        return;
      ok(
        receipt.binding === bindingHash() &&
          receipt.revision === task.revision &&
          object(pull.head).sha === head,
      );
      const advance = advanceFor(key, head);
      if (advance && advance.head === head && binding.mergeController === "github") {
        ok(
          typeof base === "string" &&
            repo.head ===
              (c.pnpmAdvance?.disjointCommits?.at(-1) ??
                c.pnpmAdvance?.sourceCommits?.at(-1) ??
                c.pnpmAdvance?.next ??
                advance.next),
        );
        const next = (await workflowAdvance(advance, { head, base, tree }, api.get, c.pnpmAdvance))
          .base;
        const evidence = history(advance, base);
        ok([next, ...evidence.previous].some((value) => value === object(pull.base).sha));
        verifiedAdvance = { head, next, ...evidence };
        base = next;
      }
      const requestReview =
        Array.isArray(c.requestReview) && c.requestReview.includes(source) && reviewers.length > 0;
      const monitorDraft = requestReview || binding.reviewOnReady === true;
      const reviewRules = {
        deferredWorkflow:
          binding.mergeController === "github" &&
          c.verification?.some(
            (s) => s.workflow === workflow && s.deferSkippedDraftRun && !s.dispatch,
          )
            ? workflow
            : undefined,
        owners,
        checks,
        approvals: 0,
        draftReview: monitorDraft,
        reviewers: binding.reviewOnReady ? [] : reviewers,
        optionalReviewers: binding.reviewOnReady ? reviewers : [],
      };
      const result = await follow(c.repo, pr, readToken, reviewRules, request, {
        repoId,
        author,
        sha: head,
        branch,
      });
      const step = result.draftReview ?? result.step;
      const rememberMerge = () => {
        ok(typeof base === "string" && current());
        db.prepare("INSERT OR REPLACE INTO merge_intents VALUES(?,?)").run(
          key,
          intentHash(url, head, base, tree),
        );
      };
      if (binding.doneState && pull.draft === false) {
        ok(
          monitorDraft &&
            workflow &&
            c.verification &&
            base === repo.head &&
            (verifiedAdvance !== undefined || object(pull.base).sha === base),
        );
        promotionSuites(
          c.verification,
          workflow,
          checks.map((check) => check.name),
          !!binding.doneState,
        );
        const authorize = async () => {
          await ownership();
          const fresh = await api.identity();
          ok(fresh.private && fresh.head === base && fresh.branch === branch);
          await eligible();
        };
        if (step === "fix-ci" || step === "changes-requested") {
          ok(positiveId(pull.commits) && pull.commits <= rounds);
          await returnToDraft({
            previousBase: verifiedAdvance?.previous,
            repo: c.repo,
            repoId,
            pr,
            sha: head,
            base,
            branch,
            key,
            author,
            request,
            token: secret(env, "HEXYBOT_SOURCE_WRITE"),
            authorize,
          });
          await status("repairing", url);
          return "redrafted" as const;
        }
        // An existing repository workflow owns the merge as soon as we promote.
        if (binding.mergeController === "github" || step !== "ready-for-human") return;
        ok(binding.mergeController === "worker");
        if (
          !(await verifiedSuites(c.verification, {
            db,
            repo: c,
            api,
            pr,
            tree,
            env,
            request,
            authorize,
          }))
        )
          return;
        await mergeVerified({
          repo: c.repo,
          repoId,
          pr,
          sha: head,
          base,
          branch,
          key,
          author,
          request,
          token: secret(env, "HEXYBOT_SOURCE_WRITE"),
          authorize: async () => {
            const latest = await follow(
              c.repo,
              pr,
              readToken,
              { owners, reviewers, checks, approvals: 0 },
              request,
              { repoId, author, sha: head, branch },
            );
            ok(latest.step === "ready-for-human");
            await authorize();
            rememberMerge();
          },
        });
        return "merged-awaiting-confirmation" as const;
      }
      const command = c.planReviewCommand === source;
      if (
        step === "wait-review" &&
        pull.draft === true &&
        requestReview &&
        (command || rules.reviewMention !== undefined)
      ) {
        db.exec(
          "CREATE TABLE IF NOT EXISTS draft_reviews (id TEXT PRIMARY KEY, sent INTEGER NOT NULL)",
        );
        const id = digest([repoId, pr, head]);
        const existing = db.prepare("SELECT sent FROM draft_reviews WHERE id=?").get(id);
        if (existing) {
          if (!existing.sent) summary.push({ ...item, url, action: "review-uncertain" });
          return;
        }
        const token = secret(env, "HEXYBOT_SOURCE_WRITE");
        let body = "/review";
        if (command && c.planReviewMarker) {
          ok(
            /^[1-9][0-9]{0,15}$/.test(task.id) &&
              Number.isSafeInteger(Number(task.id)) &&
              /^[0-9a-f]{40}$/.test(head),
          );
          body += `\n\n<!-- hexybot-plan:${task.id}:${head} -->`;
        }
        if (!command) {
          const recipient = rules.reviewMention;
          ok(recipient !== undefined);
          const account = object(
            (await new Rest(readToken, request).json(`/user/${recipient}`)).data,
          );
          const login = account.login;
          ok(
            account.id === recipient &&
              typeof login === "string" &&
              ((account.type === "Bot" &&
                reviewers.includes(recipient) &&
                /^[a-z0-9][a-z0-9-]{0,38}\[bot\]$/i.test(login)) ||
                (account.type === "User" &&
                  owners.includes(recipient) &&
                  /^[a-z0-9][a-z0-9-]{0,38}$/i.test(login))),
          );
          body = `@${login} Please review this draft.`;
        }
        await eligible();
        await ownership();
        const latest = object(await api.get(`/pulls/${pr}`));
        const tip = object(latest.head),
          target = object(latest.base),
          user = object(latest.user);
        ok(
          current() &&
            latest.state === "open" &&
            latest.draft === true &&
            user.type === "Bot" &&
            user.id === author &&
            tip.sha === head &&
            tip.ref === `hexybot/draft-${key.slice(0, 32)}` &&
            object(tip.repo).id === repoId &&
            target.ref === branch &&
            object(target.repo).id === repoId,
        );
        if (!db.prepare("INSERT OR IGNORE INTO draft_reviews VALUES(?,0)").run(id).changes) return;
        try {
          const response = await send(
            request,
            `https://api.github.com/repos/${c.repo}/issues/${pr}/comments`,
            {
              method: "POST",
              headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
              body: JSON.stringify({ body }),
            },
          );
          ok(response.status === 201 && positiveId(object(await response.json()).id));
          db.prepare("UPDATE draft_reviews SET sent=1 WHERE id=?").run(id);
          summary.push({ ...item, url, action: "review-requested" });
        } catch {
          summary.push({ ...item, url, action: "review-uncertain" });
        }
        return;
      }
      if (
        step === "draft-ready" &&
        monitorDraft &&
        Array.isArray(c.promoteDrafts) &&
        c.promoteDrafts.includes(source)
      ) {
        ok(
          c.verification &&
            workflow &&
            typeof base === "string" &&
            base === repo.head &&
            (verifiedAdvance !== undefined || object(pull.base).sha === base),
        );
        const suites = promotionSuites(
          c.verification,
          workflow,
          checks.map((check) => check.name),
          !!binding.doneState,
        );
        const authorize = async () => {
          await eligible();
          await ownership();
          const fresh = await api.identity();
          ok(current() && fresh.private && fresh.head === base && fresh.branch === branch);
        };
        const context = { db, repo: c, api, pr, tree, env, request, authorize, verifiedAdvance };
        let skipped: string | undefined;
        const links = await verifiedSuites(suites, {
          ...context,
          onSkippedDraft: (sha, parent, attempt) => {
            if (binding.offlineDraftCheck && sha === head && parent === base) skipped = attempt;
          },
        });
        let body: string;
        if (links) {
          body = `HexyBot verified draft commit \`${head}\`.${verificationEvidence(links)}`;
        } else if (skipped) {
          const { image, check, buildPaths, paths, regression } = scope;
          ok(buildPaths?.length && paths.every((path) => buildPaths.includes(path)));
          const options = {
            repo: c.repo,
            base: head,
            token: readToken,
            image,
            buildPaths,
            request,
            authorize,
            signal: AbortSignal.timeout(180000),
          };
          await authorize();
          if (
            !(await probe(options, check, verify)) ||
            (regression && !(await probe(options, regression, verify)))
          ) {
            summary.push({ ...item, url, action: "promotion-waiting" });
            return;
          }
          for (const criterion of scope.criteria ?? []) {
            if (!(await probe(options, criterion.check, verify))) {
              summary.push({ ...item, url, action: "promotion-waiting" });
              return;
            }
          }
          body = `HexyBot reran the offline check on draft commit \`${head}\`. The draft workflow was skipped. A passing run is still required after promotion.${verificationEvidence([skipped])}`;
        } else {
          summary.push({ ...item, url, action: "promotion-waiting" });
          return;
        }
        const token = secret(env, "HEXYBOT_SOURCE_WRITE");
        await updateStatus(
          db,
          digest(["draft-proof", repoId, pr, head]),
          body,
          now(),
          authorize,
          async (comment) => {
            const response = await send(
              request,
              `https://api.github.com/repos/${c.repo}/issues/${comment ? `comments/${comment}` : `${pr}/comments`}`,
              {
                method: comment ? "PATCH" : "POST",
                headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
                body: JSON.stringify({ body }),
              },
            );
            const id = object(await response.json()).id;
            ok(positiveId(id) && (!comment || String(id) === comment));
            return String(id);
          },
        );
        await promote({
          previousBase: verifiedAdvance?.previous,
          reviewOnReady: binding.reviewOnReady === true && binding.mergeController === "github",
          beforeReady: binding.mergeController === "github" ? rememberMerge : undefined,
          repo: c.repo,
          repoId,
          pr,
          sha: head,
          base,
          branch,
          key,
          token,
          request,
          authorize: async () => {
            const latest = await follow(c.repo, pr, readToken, reviewRules, request, {
              repoId,
              author,
              sha: head,
              branch,
            });
            ok((latest.draftReview ?? latest.step) === "draft-ready");
            if (skipped) {
              let confirmed = false;
              const state = await verifyPull(suites, {
                ...context,
                onSkippedDraft: (sha, parent, attempt) => {
                  confirmed = sha === head && parent === base && attempt === skipped;
                },
              });
              ok(state === "waiting" && confirmed);
            }
            await authorize();
          },
        });
        // GitHub can still return the old draft gate immediately after promotion.
        if (binding.mergeController === "github") {
          await status("waiting", url, links ?? (skipped ? [skipped] : []));
          return "marked-ready";
        }
        summary.push({ ...item, url, action: "marked-ready" });
        return;
      }
      if (step !== "fix-ci" && step !== "changes-requested") return;
      const formatter =
        verifiedAdvance && step === "fix-ci" && c.workflowAdvance?.head === head
          ? advance?.formatRepair
          : undefined;
      ok(
        base === repo.head &&
          (formatter
            ? scope.paths.includes(formatter.path) &&
              !advance?.sourceChanges?.some((change) => change.paths.includes(formatter.path))
            : base === receipt.base && object(pull.base).sha === base),
      );
      const signal = AbortSignal.timeout(900000);
      const { paths, image, check, contextPaths, revisions, buildPaths, regression } = scope;
      const budget = () =>
        Number(
          db.prepare("SELECT count FROM source_budget WHERE repo=? AND day=?").get(repoId, day)
            ?.count ?? 0,
        );
      if (budget() >= limit) return "budget";
      let beforePublish = false;
      return repairPull(
        db,
        {
          failedBeforePublish: () => beforePublish,
          rounds,
          workflow,
          policy: {
            enabled: true,
            repo: c.repo,
            repoId,
            installation,
            owners,
            mode: "approval",
            maxCalls: 1 + (revisions ?? 0),
            paths,
            image,
            check,
            contextPaths,
            revisions,
            repairBaseline: true,
          },
          authorize: async (target) => {
            signal.throwIfAborted();
            ok(target.branch === `hexybot/draft-${key.slice(0, 32)}` && current());
            const fresh = await api.identity();
            ok(fresh.private && fresh.head === base && fresh.branch === branch);
            const commit = object(await api.get(`/git/commits/${head}`));
            ok(object(commit.tree).sha === tree);
            await eligible();
            await ownership();
            signal.throwIfAborted();
          },
          execute: async (options) => {
            ok(
              db
                .prepare(
                  "INSERT INTO source_budget VALUES(?,?,1) ON CONFLICT(repo,day) DO UPDATE SET count=count+1 WHERE count<?",
                )
                .run(repoId, day, limit).changes,
            );
            ran = true;
            let publication: DraftOutcome["publication"];
            const saved = await runDraft({
              ...options,
              largeTargets,
              criteria: scope.criteria,
              buildPaths,
              progress: (phase) => {
                if (phase === "baseline") beforePublish = true;
                if (phase === "publishing") beforePublish = false;
              },
              // A published fix has already demonstrated red to green. Guard
              // both the published head and the repair against reintroducing it.
              additionalChecks: regression ? [regression] : undefined,
              signal,
              request,
              // The formatting engine reproduces a noncanonical file and checks
              // idempotence. Both versions must still pass the behavioral sandbox.
              repairBaseline: formatter ? false : options.repairBaseline,
              engine: interruptible(
                formatter ? formatEngine(formatter) : makeEngine(),
                options.authorize,
              ),
              token: secret(env, "HEXYBOT_SOURCE_WRITE"),
              outcome: (r) => {
                publication = r.publication;
              },
            });
            beforePublish = false;
            ok(
              publication &&
                publication.url === url &&
                saved.url === url &&
                publication.tree === saved.tree &&
                publication.head !== head,
            );
            db.exec("BEGIN IMMEDIATE");
            try {
              if (formatter)
                db.prepare("INSERT INTO format_heads(key,policy,head) VALUES(?,?,?)").run(
                  key,
                  digest(c.workflowAdvance),
                  publication.head,
                );
              owner.receipt(publication.head);
              db.prepare("UPDATE label_watch SET head=? WHERE key=? AND head=?").run(
                publication.head,
                key,
                head,
              );
              ok(
                db
                  .prepare("UPDATE repair_sources SET head=? WHERE key=? AND head=?")
                  .run(publication.head, key, head).changes,
              );
              ok(
                db
                  .prepare("UPDATE published_trees SET tree=? WHERE key=? AND tree=?")
                  .run(saved.tree, key, tree).changes,
              );
              db.exec("COMMIT");
            } catch (e) {
              db.exec("ROLLBACK");
              throw e;
            }
            return url;
          },
        },
        {
          repo: c.repo,
          repoId,
          installation,
          author,
          reviewers,
          pr,
          head,
          branch,
          readToken,
          request,
        },
        result.step === "fix-ci" ? (result.failedSuites ?? []) : undefined,
      );
    }
    if (previous?.state === "published" || previous?.state === "notified") {
      if (rules && previous.url && previous.state === "published") {
        const url = String(previous.url);
        try {
          const result = await repair(url);
          if (
            result === "marked-ready" ||
            result === "merged-awaiting-confirmation" ||
            result === "redrafted"
          ) {
            summary.push({ ...item, url, action: result });
            continue;
          }
          if (result) {
            summary.push({ ...item, url, action: "repair-" + result });
            continue;
          }
        } catch (error) {
          summary.push({
            ...item,
            url,
            action: error instanceof UncertainRepair ? "repair-uncertain" : "repair-blocked",
          });
          continue;
        }
      }
      if (c.verification && previous.url) {
        try {
          await checkSuites(String(previous.url));
        } catch {
          summary.push({ ...item, ...(decision ?? { action: "verification-blocked" }) });
        }
        continue;
      }
      if (previous.url && binding?.writeEnv) {
        try {
          await deliver(String(previous.url), false);
        } catch {
          summary.push({ ...item, action: "report-blocked" });
        }
      }
      summary.push({
        ...item,
        action: String(previous.state),
        ...(previous.url ? { url: String(previous.url) } : {}),
      });
      continue;
    }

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
    if (reserveMirror && !notify) {
      try {
        await eligible();
      } catch {
        summary.push({ ...item, action: "ownership-unavailable" });
        continue;
      }
    }
    db.exec("BEGIN IMMEDIATE");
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
        if (attempt && !notify && owner && scope) {
          // Release finished and expired leases under the same lock as the attempt.
          db.prepare(`DELETE FROM source_paths WHERE job=? OR NOT EXISTS (
            SELECT 1 FROM source_jobs WHERE key=job AND state='running' AND until_ms>?
          )`).run(key, now());
          const claimPath = db.prepare("INSERT OR IGNORE INTO source_paths VALUES(?,?)");
          if ([...new Set(scope.paths)].some((path) => !claimPath.run(digest(path), key).changes)) {
            db.exec("ROLLBACK");
            summary.push({ ...item, action: "waiting-paths", reason: "draft-running" });
            continue;
          }
        }
        if (attempt && !notify && reserveMirror && !reserveMirror()) {
          db.exec("ROLLBACK");
          summary.push({ ...item, action: "duplicate" });
          continue;
        }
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
    const watch =
      binding?.cancelAuthor && owner && repo.private && coordination.mode === "enforce"
        ? (head: string) => {
            ok(current() && /^[a-f0-9]{40}$/.test(head));
            db.prepare("INSERT OR REPLACE INTO label_watch VALUES(?,?,?,?,?)").run(
              key,
              source,
              issue,
              head,
              cancelBinding(binding),
            );
          }
        : undefined;
    let draftOutcome: DraftOutcome | undefined;
    try {
      ok(current());
      if (notify) {
        const response = await send(request, https(secret(env, c.notifyEnv)), {
          method: "POST",
          headers: { "content-type": "application/json", "Idempotency-Key": key },
          body: JSON.stringify({
            ...item,
            repoId: c.repoId,
            action: restricted || unscoped ? "private-review" : action,
            priority: task.priority,
          }),
        });
        await response.body?.cancel();
        db.exec("BEGIN IMMEDIATE");
        try {
          ok(finish("notified").changes);
          if (incident)
            db.prepare(
              "INSERT INTO incident_receipts VALUES(?,?,?) ON CONFLICT(key) DO UPDATE SET sent=excluded.sent,generation=excluded.generation WHERE generation<excluded.generation",
            ).run(receiptKey, now(), generation);
          db.exec("COMMIT");
        } catch (error) {
          db.exec("ROLLBACK");
          throw error;
        }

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
      const engine = makeEngine();
      await status("started");
      if (binding?.statusComment) await authorize();
      const { url, tree } = await runDraft({
        outcome: (report) => {
          draftOutcome = report;
        },
        repo: c.repo,
        taskId: key.slice(0, 32),
        recordCommit: owner?.receipt,
        beforePull: watch,
        goal,
        base: task.parent?.sha ?? repo.head,
        largeTargets,
        paths: scope.paths,
        contextPaths: scope.contextPaths,
        revisions: scope.revisions,
        check: scope.check,
        image: scope.image,
        buildPaths: scope.buildPaths,
        createPaths: scope.newTests,
        criteria: scope.criteria,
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
      db.exec("BEGIN IMMEDIATE");
      try {
        ok(finish("published", url).changes);
        db.prepare("INSERT INTO published_trees(key,tree,revision) VALUES(?,?,?)").run(
          key,
          tree,
          task.revision,
        );
        if (watch && draftOutcome?.publication) {
          const pub = draftOutcome.publication;
          ok(pub.url === url && pub.tree === tree);
          watch(pub.head);
        }
        if (rules && owner && draftOutcome?.publication) {
          const published = draftOutcome.publication;
          ok(published.url === url && published.tree === tree);
          db.prepare("INSERT INTO repair_sources VALUES(?,?,?,?)").run(
            key,
            published.head,
            repo.head,
            bindingHash(),
          );
        }
        if (!external && c.verification) {
          db.prepare("INSERT INTO maintenance_watch VALUES(?,?,?,?,?)").run(
            key,
            c.repoId,
            source,
            issue,
            watchPolicy(source),
          );
          watches.add(key);
        }
        db.exec("COMMIT");
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
      summary.push({ ...item, action: "published", url, draftOutcome });
      try {
        if (c.verification) await checkSuites(url);
        else await deliver(url, false);
      } catch {
        summary.push({
          ...item,
          ...(decision ?? { action: c.verification ? "verification-blocked" : "report-failed" }),
          url,
        });
      }
    } catch (error) {
      if (untagged && watch && db.prepare("SELECT 1 FROM label_watch WHERE key=?").get(key)) {
        finish("failed");
        summary.push({ ...item, action: "cancel-blocked", draftOutcome });
        continue;
      }
      if (untagged && !draftOutcome?.publication && finish("cancelled").changes) {
        summary.push({ ...item, action: "cancelled", draftOutcome });
        continue;
      }
      if (finish("failed").changes && ran && goal && scope) await status("blocked");
      const blocked =
        error instanceof RepeatedCandidate
          ? { action: "blocked", reason: "repeated-candidate" }
          : { action: "blocked" };
      summary.push({ ...item, ...(decision ?? blocked), draftOutcome });
    }
  }
  return summary;
}
