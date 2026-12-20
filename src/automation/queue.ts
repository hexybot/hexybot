import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { digest } from "../core.ts";
import { object, requireValue as ok, positiveId } from "../github/rest.ts";
import type { TeamSteps } from "../teams.ts";
import type { DatabasePool } from "./gateway-resources.ts";
import type { plan } from "./linked.ts";
import type { Policy } from "./policy.ts";

type Observation = { review?: string; id: string; action: string; sha?: string; repoId?: number };
function eventFor(action: string) {
  switch (action) {
    case "fix-ci":
      return "checks_failed";
    case "merged":
      return "step_merged";
    case "changes-requested":
      return "changes_requested";
    case "wait-review":
    case "wait-owners":
    case "draft-ready":
    case "ready-for-human":
    case "inspect-feedback":
    case "wait-mergeability":
      return "checks_passed";
  }
}
export type Job = {
  id: string;
  kind: string;
  payload: Record<string, unknown>;
  status: string;
  attempt: number;
  lease: string;
  revision: string;
  until: number;
  created: number;
};

export class CancelledDraftError extends Error {
  constructor() {
    super("The matching draft was cancelled. Update the request and get a fresh approval.");
  }
}

export class Queue {
  private readonly file: string;
  private readonly pool?: DatabasePool;
  private readonly connection?: DatabaseSync;
  private closed = false;
  get db(): DatabaseSync {
    ok(!this.closed);
    if (this.pool) return this.pool.get(this.file);
    ok(this.connection);
    return this.connection;
  }
  readonly p: Policy;
  private readonly secret: string;
  constructor(file: string, p: Policy, secret: string, pool?: DatabasePool) {
    ok(file !== ":memory:" && secret.length >= 32);
    this.file = file;
    this.pool = pool;
    if (!pool) this.connection = new DatabaseSync(file);
    this.p = p;
    this.secret = secret;
    const version = Number(this.db.prepare("PRAGMA user_version").get()?.user_version);
    if (version > 4) {
      this.close();
      throw new Error("Unsupported HexyBot database version.");
    }
    this.db.exec(`PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL;
  CREATE TABLE IF NOT EXISTS github_notices(tenant TEXT,event TEXT,action TEXT,subject INTEGER,received INTEGER,occurred INTEGER,PRIMARY KEY(tenant,event,subject));
  CREATE TABLE IF NOT EXISTS extensions(tenant TEXT,k TEXT,v TEXT,PRIMARY KEY(tenant,k));
    CREATE TABLE IF NOT EXISTS observations(tenant TEXT,pr INTEGER,topic TEXT,outcome TEXT,at INTEGER,PRIMARY KEY(tenant,pr,topic));
    CREATE TABLE IF NOT EXISTS extension_events(tenant TEXT,name TEXT,result TEXT,start INTEGER,duration INTEGER,micros INTEGER);
  CREATE TABLE IF NOT EXISTS work(tenant TEXT, id TEXT, kind TEXT, revision TEXT, payload TEXT, status TEXT, attempt INTEGER, lease TEXT, until INTEGER, created INTEGER, PRIMARY KEY(tenant,id));
  CREATE TABLE IF NOT EXISTS work_recovery(tenant TEXT,id TEXT,safeLease TEXT,recoveredAt INTEGER,PRIMARY KEY(tenant,id));
  CREATE TRIGGER IF NOT EXISTS delete_work_recovery AFTER DELETE ON work BEGIN
    DELETE FROM work_recovery WHERE tenant=OLD.tenant AND id=OLD.id; END;
  CREATE TABLE IF NOT EXISTS work_failures(tenant TEXT,id TEXT,message TEXT,PRIMARY KEY(tenant,id));
  CREATE TRIGGER IF NOT EXISTS clear_retried_work_failure AFTER UPDATE OF status ON work
    WHEN OLD.status='failed' AND NEW.status='queued' BEGIN
    DELETE FROM work_failures WHERE tenant=NEW.tenant AND id=NEW.id; END;
  CREATE TRIGGER IF NOT EXISTS delete_work_failure AFTER DELETE ON work BEGIN
    DELETE FROM work_failures WHERE tenant=OLD.tenant AND id=OLD.id; END;
  CREATE TABLE IF NOT EXISTS capacity(tenant TEXT,slot TEXT,model TEXT,hints TEXT,warning INTEGER,PRIMARY KEY(tenant,slot));
  CREATE TABLE IF NOT EXISTS inference(tenant TEXT,id TEXT,kind TEXT,model TEXT,profile TEXT,at INTEGER,micros INTEGER,input INTEGER,output INTEGER,fallback INTEGER,result TEXT);
  CREATE INDEX IF NOT EXISTS inference_time ON inference(tenant,at);
  CREATE INDEX IF NOT EXISTS inference_task ON inference(tenant,id);
  CREATE TABLE IF NOT EXISTS usage(tenant TEXT,day TEXT,model TEXT,input INTEGER,output INTEGER,calls INTEGER,priced INTEGER,estimate REAL,PRIMARY KEY(tenant,day,model));
  CREATE TABLE IF NOT EXISTS reservations(tenant TEXT, day TEXT, bucket TEXT, used INTEGER, PRIMARY KEY(tenant,day,bucket));
  CREATE TABLE IF NOT EXISTS concepts(tenant TEXT,id TEXT,terms TEXT,PRIMARY KEY(tenant,id));
  CREATE TABLE IF NOT EXISTS stops(tenant TEXT PRIMARY KEY);
  CREATE INDEX IF NOT EXISTS ready ON work(tenant,revision,status,created);
  CREATE INDEX IF NOT EXISTS recent_jobs ON work(tenant,revision,created DESC,id)
    WHERE kind IN ('draft','question','triage');
  CREATE INDEX IF NOT EXISTS issue_jobs ON work(tenant,revision,json_extract(payload,'$.number'),created DESC,id)
    WHERE kind IN ('draft','question','triage');
  CREATE TABLE IF NOT EXISTS checkpoints(tenant TEXT, id TEXT, input TEXT, patch TEXT, publishing INTEGER NOT NULL DEFAULT 0, fresh INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(tenant,id));
  CREATE TABLE IF NOT EXISTS sessions(tenant TEXT,id TEXT,binding TEXT,reference TEXT,PRIMARY KEY(tenant,id,binding));
  CREATE TABLE IF NOT EXISTS team_steps(tenant TEXT,id TEXT,slot INTEGER,input TEXT,value TEXT,PRIMARY KEY(tenant,id,slot));
  CREATE TABLE IF NOT EXISTS links(tenant TEXT,id TEXT,number INTEGER,PRIMARY KEY(tenant,id));
  CREATE TABLE IF NOT EXISTS plans(tenant TEXT,revision TEXT,issue INTEGER,definition TEXT,PRIMARY KEY(tenant,revision,issue));
  CREATE TABLE IF NOT EXISTS polling(tenant TEXT,revision TEXT,issue INTEGER,next INTEGER,archived INTEGER,generation INTEGER,PRIMARY KEY(tenant,revision,issue));
  CREATE TABLE IF NOT EXISTS snapshots(tenant TEXT,revision TEXT,sequence INTEGER,report TEXT,PRIMARY KEY(tenant,revision));
  CREATE TABLE IF NOT EXISTS completed(tenant TEXT, id TEXT, finished INTEGER, PRIMARY KEY(tenant,id));
  CREATE TRIGGER IF NOT EXISTS mark_complete AFTER UPDATE OF status ON work
    WHEN NEW.status IN ('done','rejected','cancelled') BEGIN
    INSERT OR REPLACE INTO completed VALUES(NEW.tenant,NEW.id,unixepoch()*1000); END;
  INSERT OR IGNORE INTO completed SELECT tenant,id,unixepoch()*1000 FROM work WHERE status IN ('done','rejected','cancelled');
  `);
    if (version < 4)
      this.tx(() => {
        if (Number(this.db.prepare("PRAGMA user_version").get()?.user_version) === 4) return;
        this.db.exec(`ALTER TABLE inference ADD COLUMN response TEXT;
        CREATE UNIQUE INDEX inference_response ON inference(response);
        ALTER TABLE checkpoints ADD COLUMN response TEXT;
        PRAGMA user_version=4;`);
      });
    const hasNoticeTime = () =>
      this.db
        .prepare("SELECT 1 FROM pragma_table_info('github_notices') WHERE name='occurred'")
        .get();
    if (!hasNoticeTime())
      this.tx(() => {
        if (!hasNoticeTime())
          this.db.exec("ALTER TABLE github_notices ADD COLUMN occurred INTEGER");
      });
  }
  close() {
    if (this.closed) return;
    this.closed = true;
    if (this.pool) this.pool.close(this.file);
    else this.connection?.close();
  }
  private tx<T>(fn: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const result = fn();
      this.db.exec("COMMIT");
      return result;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }
  sign(id: string) {
    return (
      id +
      "." +
      createHmac("sha256", this.secret)
        .update(JSON.stringify([this.p.tenant, this.p.revision, id]))
        .digest("hex")
        .slice(0, 32)
    );
  }
  verify(ref: string) {
    ok(/^[a-f0-9]{32}\.[a-f0-9]{32}$/.test(ref));
    const id = ref.slice(0, 32);
    ok(timingSafeEqual(Buffer.from(this.sign(id)), Buffer.from(ref)));
    return id;
  }
  get(id: string): Job | undefined {
    const row = this.db
      .prepare("SELECT * FROM work WHERE tenant=? AND id=?")
      .get(this.p.tenant, id);
    if (row) return { ...row, payload: JSON.parse(String(row.payload)) } as Job;
  }
  progress(job: Job, stage: import("../drafts/workflow.ts").Stage) {
    this.tx(() => {
      this.guard(job);
      ok(job.kind === "draft");
      const prior = this.get(job.id)?.payload.timeline;
      const timeline = [
        ...(Array.isArray(prior) ? prior.slice(-31) : []),
        { stage, attempt: job.attempt, at: Date.now() },
      ];
      this.db
        .prepare(
          "UPDATE work SET payload=json_set(payload,'$.stage',?,'$.timeline',json(?)) WHERE tenant=? AND id=?",
        )
        .run(stage, JSON.stringify(timeline), this.p.tenant, job.id);
    });
  }
  draftOutcome(job: Job, report: import("../drafts/workflow.ts").DraftOutcome) {
    return this.tx(() => {
      this.guard(job);
      ok(job.kind === "draft");
      const operationId = randomUUID();
      this.db
        .prepare(
          "UPDATE work SET payload=json_set(payload,'$.draftOutcome',json(?)) WHERE tenant=? AND id=?",
        )
        .run(
          JSON.stringify({ ...report, attempt: job.attempt, operationId }),
          this.p.tenant,
          job.id,
        );
      return operationId;
    });
  }
  history(number: number, owner: number, base: string, version: string, ticketContext?: string) {
    return this.db
      .prepare(`SELECT json_extract(payload,'$.question') AS question,json_extract(payload,'$.message') AS answer
      FROM work WHERE tenant=? AND revision=? AND kind='question' AND status='done'
      AND json_extract(payload,'$.number')=? AND json_extract(payload,'$.actor.id')=?
      AND json_extract(payload,'$.base')=? AND json_extract(payload,'$.version')=?
      AND (json_extract(payload,'$.ticketOwner') IS NULL OR json_extract(payload,'$.ticketContext')=?)
      ORDER BY created DESC,rowid DESC LIMIT 3`)
      .all(this.p.tenant, this.p.revision, number, owner, base, version, ticketContext ?? null)
      .reverse();
  }
  hasQuestionFollowUp(number: number, owner: number, base: string, version: string) {
    return Boolean(
      this.db
        .prepare(`SELECT 1 FROM work question WHERE tenant=? AND revision=? AND kind='question' AND status='done'
      AND json_extract(payload,'$.number')=? AND json_extract(payload,'$.actor.id')=?
      AND json_extract(payload,'$.base')=? AND json_extract(payload,'$.version')=?
      AND (json_extract(payload,'$.verb')='plan' OR (json_extract(payload,'$.followUp')=1 AND EXISTS (
        SELECT 1 FROM work comment WHERE comment.tenant=question.tenant AND comment.revision=question.revision
        AND comment.kind='comment'
        AND json_extract(comment.payload,'$.number')=json_extract(question.payload,'$.number')
        AND ((comment.status IN ('queued','running') AND json_extract(comment.payload,'$.planOffer')=question.id)
          OR (comment.status='done' AND json_extract(comment.payload,'$.offer.plan')=question.id))
      ))) LIMIT 1`)
        .get(this.p.tenant, this.p.revision, number, owner, base, version),
    );
  }
  linkedIssue(id: string) {
    const row = this.db
      .prepare("SELECT number FROM links WHERE tenant=? AND id=?")
      .get(this.p.tenant, id);
    if (!row) return;
    ok(typeof row.number === "number");
    return row.number;
  }
  reserveIssue(id: string) {
    this.tx(() => {
      ok(!this.stopped());
      this.writeAttempt();
      this.db.prepare("INSERT INTO links VALUES(?,?,NULL)").run(this.p.tenant, id);
    });
  }
  saveIssue(id: string, number: number) {
    ok(
      this.db
        .prepare("UPDATE links SET number=? WHERE tenant=? AND id=? AND number IS NULL")
        .run(number, this.p.tenant, id).changes,
    );
  }
  storedPlans(dueOnly = false): ReturnType<typeof plan>[] {
    return this.db
      .prepare(`SELECT definition FROM plans LEFT JOIN polling USING(tenant,revision,issue)
        WHERE tenant=? AND revision=? AND (?=0 OR next IS NULL OR (archived=0 AND next<=?))
        ORDER BY issue`)
      .all(this.p.tenant, this.p.revision, Number(dueOnly), Date.now())
      .map((row) => JSON.parse(String(row.definition)));
  }
  storePlan(entry: ReturnType<typeof plan>, validate: () => boolean) {
    return this.tx(() => {
      ok(!this.stopped());
      if (!validate()) return entry.issue;
      ok(
        !this.db
          .prepare(
            "SELECT 1 FROM work WHERE tenant=? AND kind='draft' AND status='running' AND json_extract(payload,'$.number')=?",
          )
          .get(this.p.tenant, entry.issue),
      );
      this.db
        .prepare("INSERT INTO plans VALUES(?,?,?,?)")
        .run(this.p.tenant, this.p.revision, entry.issue, JSON.stringify(entry));
      return entry.issue;
    });
  }
  stalePlan(issue: number) {
    return Boolean(
      this.db
        .prepare("SELECT 1 FROM plans WHERE tenant=? AND issue=? LIMIT 1")
        .get(this.p.tenant, issue),
    );
  }
  wake(issue: number) {
    this.db
      .prepare(`INSERT INTO polling VALUES(?,?,?,0,0,1)
   ON CONFLICT(tenant,revision,issue) DO UPDATE SET next=0,archived=0,generation=generation+1`)
      .run(this.p.tenant, this.p.revision, issue);
  }
  singleRoot() {
    const linked = this.p.linked;
    const all = [
      ...(Array.isArray(linked) ? linked : linked ? [linked] : []),
      ...this.storedPlans(),
    ];
    ok(all.length <= 1);
    return all[0]?.issue;
  }
  private snapshotKey(issue?: number) {
    if (!Array.isArray(this.p.linked) && this.p.linked?.issue === issue) return this.p.revision;
    return `${this.p.revision}/${issue}`;
  }
  snapshot(issue = this.singleRoot()) {
    const row = this.db
      .prepare("SELECT sequence,report FROM snapshots WHERE tenant=? AND revision=?")
      .get(this.p.tenant, this.snapshotKey(issue));
    const state = this.db
      .prepare(
        "SELECT next,archived,generation FROM polling WHERE tenant=? AND revision=? AND issue=?",
      )
      .get(this.p.tenant, this.p.revision, issue ?? 0);
    return {
      archived: state?.archived === 1,
      nextAt: Number(state?.next ?? 0),
      generation: Number(state?.generation ?? 0),
      sequence: Number(row?.sequence ?? 0),
      report: row ? JSON.parse(String(row.report)) : null,
    };
  }
  recordSnapshot(
    previous: ReturnType<Queue["snapshot"]>,
    report: { status: string; issue: number; steps: Observation[]; gatesPassed?: boolean },
  ) {
    this.tx(() => {
      const state = this.snapshot(report.issue);
      ok(
        !this.stopped() &&
          state.sequence === previous.sequence &&
          state.generation === previous.generation,
      );
      if (report.gatesPassed)
        this.db
          .prepare(`UPDATE work SET until=0 WHERE tenant=? AND revision=? AND kind='draft' AND status='queued'
        AND json_extract(payload,'$.waitingGate')=1 AND json_extract(payload,'$.number')=?`)
          .run(this.p.tenant, this.p.revision, report.issue);
      const sequence = previous.sequence + 1;
      const archived = ["merged", "completed"].includes(report.status);
      const same =
        JSON.stringify(previous.report) === JSON.stringify(report) &&
        !report.steps.some((step) => step.action === "unavailable");
      const next =
        Date.now() + 1000 * (same ? this.p.tracking.idleSeconds : this.p.tracking.activeSeconds);
      this.db
        .prepare(`INSERT INTO polling VALUES(?,?,?,?,?,?)
      ON CONFLICT(tenant,revision,issue) DO UPDATE SET next=excluded.next,archived=excluded.archived
      WHERE generation=excluded.generation`)
        .run(
          this.p.tenant,
          this.p.revision,
          report.issue,
          next,
          Number(archived),
          previous.generation,
        );
      this.db
        .prepare("INSERT OR REPLACE INTO snapshots VALUES(?,?,?,?)")
        .run(this.p.tenant, this.snapshotKey(report.issue), sequence, JSON.stringify(report));
      for (const step of report.steps) {
        const last = previous.report?.steps.find((s: Observation) => s.id === step.id);
        const event = eventFor(step.review ?? step.action);
        if (
          event &&
          (!last || last.sha !== step.sha || eventFor(last.review ?? last.action) !== event)
        )
          this.alert(
            digest([this.p.tenant, "linked", report.issue, step.id]).slice(0, 32),
            report.issue,
            event,
            sequence,
            step,
          );
      }
      if (previous.report?.status !== report.status)
        this.alert(
          digest([this.p.tenant, "linked", report.issue]).slice(0, 32),
          report.issue,
          report.status,
          sequence,
        );
    });
  }
  private alert(
    task: string,
    issue: unknown,
    status: string,
    sequence?: number,
    observation?: Observation,
  ) {
    if (typeof issue !== "number") return;
    for (const route of this.p.notifications ?? []) {
      if (!route.events.includes(status) || (route.issue !== undefined && route.issue !== issue))
        continue;
      this.insert(
        "notify",
        {
          destination: route.id,
          task,
          issue,
          status,
          sequence,
          step: observation?.id,
          sha: observation?.sha,
          repoId: observation?.repoId,
        },
        digest([task, route.id, status, sequence]),
      );
    }
  }
  deliveries() {
    return this.db
      .prepare(`SELECT id,status,attempt,until,created,json_extract(payload,'$.destination') AS destination,
      json_extract(payload,'$.task') AS task,json_extract(payload,'$.step') AS step,json_extract(payload,'$.status') AS event FROM work
      WHERE tenant=? AND kind='notify' ORDER BY created DESC LIMIT 500`)
      .all(this.p.tenant);
  }
  defer(job: Job, until = Date.now() + 300000, gate = false) {
    this.tx(() => {
      this.guard(job);
      this.db
        .prepare(
          "UPDATE work SET status='queued',attempt=attempt-1,until=?,lease='',payload=json_set(payload,'$.waitingGate',?) WHERE tenant=? AND id=?",
        )
        .run(until, Number(gate), this.p.tenant, job.id);
    });
  }
  list(status?: string) {
    return this.db
      .prepare(
        `SELECT w.id,w.kind,w.status,w.attempt,w.revision,w.created,w.until,r.recoveredAt,f.message AS failure
         FROM work w LEFT JOIN work_failures f ON w.status='failed' AND f.tenant=w.tenant AND f.id=w.id
         LEFT JOIN work_recovery r ON r.tenant=w.tenant AND r.id=w.id
         WHERE w.tenant=? AND (? IS NULL OR w.status=?) ORDER BY w.created DESC`,
      )
      .all(this.p.tenant, status ?? null, status ?? null);
  }
  // Keep a bounded summary, without storing webhook bodies or alert details.
  notice(
    event: string,
    action: string,
    options: { subject?: number; occurred?: number; pause?: boolean } = {},
  ) {
    const { subject = 0, occurred = null, pause = false } = options;
    this.tx(() => {
      if (pause) {
        this.stop();
        this.db
          .prepare(
            "UPDATE work SET status='failed',lease='',until=0 WHERE tenant=? AND status='running'",
          )
          .run(this.p.tenant);
      }
      this.db
        .prepare(`INSERT OR REPLACE INTO github_notices (tenant,event,subject,action,received,occurred)
          SELECT ?,?,?,?,?,?
          WHERE NOT EXISTS (
            SELECT 1 FROM github_notices WHERE tenant=? AND event=? AND subject=?
            AND occurred IS NOT NULL AND (? IS NULL OR occurred > ?)
          )`)
        .run(
          this.p.tenant,
          event,
          subject,
          action,
          Date.now(),
          occurred,
          this.p.tenant,
          event,
          subject,
          occurred,
          occurred,
        );
      this.db
        .prepare(
          "DELETE FROM github_notices WHERE rowid IN (SELECT rowid FROM github_notices WHERE tenant=? ORDER BY rowid DESC LIMIT -1 OFFSET 20)",
        )
        .run(this.p.tenant);
    });
  }
  notices() {
    return this.db
      .prepare(
        "SELECT event,action,subject,received FROM github_notices WHERE tenant=? ORDER BY rowid DESC",
      )
      .all(this.p.tenant);
  }
  stopped() {
    return (
      !this.p.enabled || !!this.db.prepare("SELECT 1 FROM stops WHERE tenant=?").get(this.p.tenant)
    );
  }
  stop() {
    this.db.prepare("INSERT OR IGNORE INTO stops VALUES (?)").run(this.p.tenant);
  }
  start() {
    this.db.prepare("DELETE FROM stops WHERE tenant=?").run(this.p.tenant);
  }
  budget() {
    const rows = this.db
      .prepare("SELECT bucket,used FROM reservations WHERE tenant=? AND day=?")
      .all(this.p.tenant, new Date().toISOString().slice(0, 10));
    const used = (name: string) => Number(rows.find((row) => row.bucket === name)?.used ?? 0);
    return {
      trackingReads: used(`tracking-${new Date().getUTCHours()}`),
      writes: used("writes"),
      modelMicros: used("model-micros"),
      calls: used("model"),
    };
  }
  writeAttempt(job?: Job) {
    if (job) {
      // Commit the boundary before dispatch, even if the response never arrives.
      return this.tx(() => {
        this.guard(job);
        this.db
          .prepare(
            "UPDATE work_recovery SET safeLease=NULL WHERE tenant=? AND id=? AND safeLease=?",
          )
          .run(this.p.tenant, job.id, job.lease);
        this.charge("writes", this.p.tracking.writesPerDay);
      });
    }
    ok(!this.stopped());
    this.charge("writes", this.p.tracking.writesPerDay);
  }
  trackingRead() {
    ok(!this.stopped());
    this.charge(`tracking-${new Date().getUTCHours()}`, this.p.tracking.readsPerHour);
  }
  private reserveModel() {
    const { callMicros, modelMicrosPerDay } = this.p.tracking;
    if (callMicros) this.charge("model-micros", modelMicrosPerDay, callMicros);
    this.charge("model", this.p.maxCalls);
  }
  private charge(bucket: string, max: number, amount = 1) {
    const day = new Date().toISOString().slice(0, 10);
    const r = this.db
      .prepare(
        "INSERT INTO reservations VALUES (?,?,?,?) ON CONFLICT(tenant,day,bucket) DO UPDATE SET used=used+excluded.used WHERE used+excluded.used<=?",
      )
      .run(this.p.tenant, day, bucket, amount, max);
    if (!r.changes) throw new Error("Daily limit exceeded.");
  }
  reservePanelTest() {
    this.tx(() => {
      ok(!this.stopped());
      this.reserveModel();
    });
  }
  cost() {
    return Number(
      this.db
        .prepare("SELECT used FROM reservations WHERE tenant=? AND day=? AND bucket='model'")
        .get(this.p.tenant, new Date().toISOString().slice(0, 10))?.used ?? 0,
    );
  }
  reserve(job: Job, allocate?: () => void) {
    this.tx(() => {
      this.guard(job);
      allocate?.();
      // A possible follow-up can turn out to be directed at someone else.
      // Count it only when the live thread warrants a model call.
      if (job.kind === "conversation") {
        const id = object(job.payload.conversation).id;
        ok(positiveId(id));
        this.charge(`reporter-${id}`, this.p.perReporter);
      }
      this.reserveModel();
    });
  }
  private insert(kind: string, payload: Record<string, unknown>, key: string, reporter?: number) {
    // Different delivery or approval IDs may refer to the same requested patch.
    const identity =
      kind === "draft"
        ? [
            payload.number,
            payload.version,
            payload.base,
            payload.answer,
            payload.task,
            payload.evidenceHash,
          ]
        : key;
    const id = digest([this.p.tenant, this.p.revision, kind, identity]).slice(0, 32);
    const data = JSON.stringify(payload);
    ok(Buffer.byteLength(data) <= 65536);
    const result = this.db
      .prepare("INSERT OR IGNORE INTO work VALUES(?,?,?,?,?,'queued',0,'',0,?)")
      .run(this.p.tenant, id, kind, this.p.revision, data, Date.now());
    if (result.changes && reporter) this.charge(`reporter-${reporter}`, this.p.perReporter);
    return id;
  }
  enqueue(kind: string, payload: Record<string, unknown>, key: string, reporter?: number) {
    return this.tx(() => {
      ok(!this.stopped());
      return this.insert(kind, payload, key, reporter);
    });
  }
  enqueuePlanProposal(payload: Record<string, unknown>, key: string, reporter: number) {
    return this.tx(() => {
      ok(!this.stopped());
      const id = this.insert("triage", payload, key, reporter);
      // A fresh typed command can recover a failed checkbox request. A running
      // or completed job retains its original authorization and receipt.
      if (!payload.checkbox) {
        this.db
          .prepare(
            `UPDATE work SET payload=?,status='queued',attempt=0,until=0,lease=''
             WHERE tenant=? AND id=? AND status='failed' AND json_type(payload,'$.checkbox')='object'`,
          )
          .run(JSON.stringify(payload), this.p.tenant, id);
      }
      return id;
    });
  }
  claim() {
    return this.tx(() => {
      if (this.stopped()) return;
      const now = Date.now(),
        tenant = this.p.tenant;
      const expired = this.db
        .prepare(`SELECT w.id, w.revision, w.attempt, w.lease=r.safeLease AS safe, c.publishing
        FROM work w LEFT JOIN work_recovery r USING(tenant,id)
        LEFT JOIN checkpoints c USING(tenant,id)
        WHERE w.tenant=? AND w.status='running' AND w.until<=?`)
        .all(tenant, now);
      for (const { id, revision, attempt, safe, publishing } of expired) {
        ok(typeof id === "string");
        const resume =
          safe &&
          !publishing &&
          revision === this.p.revision &&
          Number(attempt) < this.p.maxAttempts;
        this.db
          .prepare("UPDATE work SET status=?,lease='',until=0 WHERE tenant=? AND id=?")
          .run(resume ? "queued" : "failed", tenant, id);
        if (resume)
          this.db
            .prepare("UPDATE work_recovery SET recoveredAt=? WHERE tenant=? AND id=?")
            .run(now, tenant, id);
        else
          this.db
            .prepare("INSERT OR REPLACE INTO work_failures VALUES(?,?,?)")
            .run(
              tenant,
              id,
              "Worker interrupted. Check external changes, policy and attempt limits before retrying.",
            );
      }
      const row = this.db
        .prepare(
          `SELECT w.id FROM work w WHERE w.tenant=? AND w.revision=? AND w.status='queued' AND w.until<=?
           AND NOT EXISTS (SELECT 1 FROM work a WHERE a.tenant=w.tenant AND a.status='running'
           AND json_extract(a.payload,'$.number')=json_extract(w.payload,'$.number'))
           ORDER BY w.created,w.rowid LIMIT 1`,
        )
        .get(tenant, this.p.revision, now);
      if (!row) return;
      const id = String(row.id);
      this.db
        .prepare(
          "UPDATE work SET lease=?,until=?,status='running',attempt=attempt+1 WHERE tenant=? AND id=?",
        )
        .run(randomUUID(), now + 900000, tenant, id);
      const job = this.get(id);
      // Legacy workers and jobs with other delivery paths have no safe lease.
      if (job && ["draft", "triage", "question", "comment"].includes(job.kind))
        this.db
          .prepare(`INSERT INTO work_recovery(tenant,id,safeLease) VALUES(?,?,?)
          ON CONFLICT(tenant,id) DO UPDATE SET safeLease=excluded.safeLease`)
          .run(tenant, id, job.lease);
      if (job && ["draft", "triage", "question"].includes(job.kind))
        this.alert(job.id, job.payload.number, "started");
      return job;
    });
  }
  guard(job: Job) {
    const active = this.get(job.id);
    ok(
      !this.stopped() &&
        active?.status === "running" &&
        active.lease === job.lease &&
        active.revision === this.p.revision &&
        active.until > Date.now(),
    );
  }
  finish(
    job: Job,
    status: "waiting" | "done" | "failed" | "rejected",
    payload: Record<string, unknown>,
    effects: { kind: string; payload: Record<string, unknown>; key?: string }[] = [],
    failure?: string,
  ) {
    this.tx(() => {
      this.guard(job);
      if (job.kind === "draft") {
        const prior = this.get(job.id)?.payload;
        if (Array.isArray(prior?.timeline)) payload = { ...payload, timeline: prior.timeline };
        if (prior?.draftOutcome) payload = { ...payload, draftOutcome: prior.draftOutcome };
      }
      ok(Buffer.byteLength(JSON.stringify(payload)) <= 65536);
      this.db
        .prepare("UPDATE work SET status=?,payload=?,until=0,lease='' WHERE tenant=? AND id=?")
        .run(status, JSON.stringify(payload), this.p.tenant, job.id);
      if (status === "failed" && failure)
        this.db
          .prepare("INSERT INTO work_failures(tenant,id,message) VALUES(?,?,?)")
          .run(this.p.tenant, job.id, failure);
      if (status !== "failed") this.clearTeam(job.id);
      if (status === "done")
        this.db
          .prepare("DELETE FROM checkpoints WHERE tenant=? AND id=?")
          .run(this.p.tenant, job.id);
      if (["triage", "draft", "question"].includes(job.kind) || (status === "failed" && failure))
        this.alert(
          job.id,
          job.payload.number,
          job.kind === "draft" && status === "done" ? "draft" : status,
        );
      for (const effect of effects) this.insert(effect.kind, effect.payload, effect.key ?? job.id);
    });
  }
  decide(
    job: Job,
    ref: string,
    decision: "approve" | "reject" | "answer",
    extra: Record<string, unknown>,
    closure?: Record<string, unknown>,
  ) {
    this.tx(() => {
      this.guard(job);
      const id = this.verify(ref);
      const proposal = this.get(id);
      ok(proposal?.status === "waiting" && proposal.revision === this.p.revision);
      this.db
        .prepare("UPDATE work SET status=? WHERE tenant=? AND id=?")
        .run(decision === "reject" ? "rejected" : "done", this.p.tenant, id);
      if (decision === "reject") {
        this.alert(id, proposal.payload.number, "rejected");
        if (closure) this.insert("comment", closure, job.id);
      }
      if (decision !== "reject") {
        const next = this.insert(
          decision === "approve" ? "draft" : "triage",
          { ...proposal.payload, ...extra, proposal: id },
          id,
        );
        if (decision === "approve" && this.get(next)?.status === "cancelled")
          throw new CancelledDraftError();
      }
      this.db
        .prepare("UPDATE work SET status='done',until=0,lease='' WHERE tenant=? AND id=?")
        .run(this.p.tenant, job.id);
    });
  }
  agentSession(job: Job, binding: string, value?: string | null) {
    return this.tx(() => {
      this.guard(job);
      const args = [this.p.tenant, job.id, binding] as const;
      if (value === null)
        this.db.prepare("DELETE FROM sessions WHERE tenant=? AND id=? AND binding=?").run(...args);
      else if (value !== undefined) {
        ok(value.length && Buffer.byteLength(value) <= 4096);
        this.db.prepare("INSERT INTO sessions VALUES(?,?,?,?)").run(...args, value);
      } else {
        const row = this.db
          .prepare("SELECT reference FROM sessions WHERE tenant=? AND id=? AND binding=?")
          .get(...args);
        return row ? String(row.reference) : undefined;
      }
    });
  }
  private clearTeam(id: string) {
    this.db.prepare("DELETE FROM sessions WHERE tenant=? AND id=?").run(this.p.tenant, id);
    this.db.prepare("DELETE FROM team_steps WHERE tenant=? AND id=?").run(this.p.tenant, id);
  }
  teamSteps(job: Job): TeamSteps {
    const scope = (slot: number, input: string) => {
      this.guard(job);
      ok(
        job.kind === "draft" &&
          Number.isInteger(slot) &&
          slot >= 0 &&
          slot <= 2 &&
          /^[a-f0-9]{64}$/.test(input),
      );
      return [this.p.tenant, job.id, slot, input] as const;
    };
    return {
      read: (slot, input) =>
        this.tx(() => {
          const row = this.db
            .prepare("SELECT value FROM team_steps WHERE tenant=? AND id=? AND slot=? AND input=?")
            .get(...scope(slot, input));
          if (!row) return;
          ok(typeof row.value === "string");
          return row.value;
        }),
      save: (slot, input, value) =>
        this.tx(() => {
          ok(Buffer.byteLength(value) <= 16384);
          this.db
            .prepare("INSERT OR REPLACE INTO team_steps VALUES(?,?,?,?,?)")
            .run(...scope(slot, input), value);
        }),
    };
  }
  redirect(id: string, instruction: string) {
    return this.tx(() => {
      const job = this.get(id);
      ok(
        job &&
          job.kind === "draft" &&
          job.revision === this.p.revision &&
          !this.stopped() &&
          ["queued", "running"].includes(job.status) &&
          !this.checkpoint(id)?.publishing &&
          job.payload.actor,
      );
      const { number, version, actor, base } = job.payload;
      this.db
        .prepare("UPDATE work SET status='cancelled',lease='',until=0 WHERE tenant=? AND id=?")
        .run(this.p.tenant, id);
      this.clearTeam(id);
      return this.insert(
        "triage",
        { number, version, actor, base, instruction },
        digest([id, instruction]),
      );
    });
  }
  cancel(id: string) {
    this.tx(() => {
      ok(
        this.db
          .prepare(
            "UPDATE work SET status='cancelled',lease='',until=0 WHERE tenant=? AND id=? AND status IN ('waiting','queued','running','failed','held')",
          )
          .run(this.p.tenant, id).changes,
      );
      const job = this.get(id);
      if (
        !this.stopped() &&
        job?.revision === this.p.revision &&
        ["triage", "draft", "question"].includes(job.kind)
      )
        this.alert(id, job.payload.number, "cancelled");
      this.clearTeam(id);
    });
  }
  retry(id: string) {
    ok(
      this.db
        .prepare(
          "UPDATE work SET status='queued' WHERE tenant=? AND id=? AND revision=? AND status='failed' AND attempt<?",
        )
        .run(this.p.tenant, id, this.p.revision, this.p.maxAttempts).changes,
    );
  }
  private checkpoint(id: string) {
    return this.db
      .prepare("SELECT * FROM checkpoints WHERE tenant=? AND id=?")
      .get(this.p.tenant, id);
  }
  restore(job: Job, input: string) {
    this.guard(job);
    const saved = this.checkpoint(job.id);
    if (typeof saved?.patch !== "string") return;
    ok(saved.input === input);
    return saved.patch;
  }
  isPublishing(job: Job) {
    this.guard(job);
    return this.checkpoint(job.id)?.publishing === 1;
  }
  fresh(job: Job) {
    this.guard(job);
    return this.checkpoint(job.id)?.fresh === 1;
  }
  save(job: Job, input: string, patch: string, response?: string) {
    this.tx(() => {
      this.guard(job);
      ok(
        job.kind === "draft" &&
          Buffer.byteLength(patch) <= 196608 + (/^[0-2]:/.test(patch) ? 2 : 0),
      );
      this.db
        .prepare(
          "INSERT INTO checkpoints(tenant,id,input,patch,response) VALUES(?,?,?,?,?) ON CONFLICT(tenant,id) DO UPDATE SET input=excluded.input,patch=excluded.patch,response=excluded.response",
        )
        .run(this.p.tenant, job.id, input, patch, response ?? null);
    });
  }
  publishing(job: Job) {
    this.tx(() => {
      this.guard(job);
      this.db
        .prepare(
          "INSERT INTO checkpoints(tenant,id,publishing) VALUES(?,?,1) ON CONFLICT(tenant,id) DO UPDATE SET publishing=1,fresh=0",
        )
        .run(this.p.tenant, job.id);
    });
  }
  transient(job: Job, retryAt = 0) {
    this.tx(() => {
      this.guard(job);
      const retry = job.attempt < this.p.maxAttempts;
      if (!retry && ["triage", "draft", "question"].includes(job.kind))
        this.alert(job.id, job.payload.number, "failed");
      const after = retry ? Math.max(retryAt, Date.now() + 15_000 * 2 ** (job.attempt - 1)) : 0;
      this.db
        .prepare("UPDATE work SET status=?,until=?,lease='' WHERE tenant=? AND id=?")
        .run(retry ? "queued" : "failed", after, this.p.tenant, job.id);
    });
  }
  restart(id: string) {
    this.tx(() => {
      ok(this.checkpoint(id)?.publishing !== 1);
      this.clearTeam(id);
      ok(
        this.db
          .prepare(
            "UPDATE work SET status='queued',attempt=0,until=0 WHERE tenant=? AND id=? AND revision=? AND status='failed' AND kind='draft'",
          )
          .run(this.p.tenant, id, this.p.revision).changes,
      );
      this.db
        .prepare(
          "INSERT INTO checkpoints(tenant,id,fresh) VALUES(?,?,1) ON CONFLICT(tenant,id) DO UPDATE SET input=NULL,patch=NULL,response=NULL,fresh=1",
        )
        .run(this.p.tenant, id);
    });
  }
  spending() {
    const now = Date.now(),
      date = new Date(now),
      month = Date.UTC(date.getUTCFullYear(), date.getUTCMonth());
    const row = this.db
      .prepare(
        "SELECT sum(micros) month,sum(micros) FILTER(WHERE at>=?) day FROM inference WHERE tenant=? AND at>=?",
      )
      .get(now - (now % 86400000), this.p.tenant, month);
    return { day: Number(row?.day ?? 0), month: Number(row?.month ?? 0) };
  }
  health() {
    const now = Date.now();
    const counts = this.db
      .prepare(`SELECT count(*) FILTER(WHERE status='failed') AS failed,
    count(*) FILTER(WHERE status='running' AND until<=?) AS expired,
    count(*) FILTER(WHERE status='queued' AND until<=? AND created<=?) AS overdue,
    count(*) FILTER(WHERE status IN ('waiting','queued','held') AND revision<>?) AS stale
    FROM work WHERE tenant=?`)
      .get(now, now, now - 900000, this.p.revision, this.p.tenant);
    ok(counts);
    const budgetExhausted = this.cost() >= this.p.maxCalls;
    const spend = this.spending();
    const spendingAlert = (["day", "month"] as const).some((k) => {
      const cap = this.p.routing?.[k];
      return cap !== undefined && cap > 0 && spend[k] >= cap * 0.9;
    });
    return {
      failed: Number(counts.failed),
      expired: Number(counts.expired),
      overdue: Number(counts.overdue),
      stale: Number(counts.stale),
      paused: this.stopped(),
      budgetExhausted,
      alert:
        spendingAlert ||
        budgetExhausted ||
        this.cost() >= Math.ceil(this.p.maxCalls * 0.9) ||
        !!this.db
          .prepare("SELECT 1 FROM capacity WHERE tenant=? AND warning>?")
          .get(this.p.tenant, now) ||
        Object.values(counts).some((n) => Number(n) > 0),
    };
  }
  redact(days: number) {
    ok(Number.isSafeInteger(days) && days >= 1 && days <= 3650);
    return this.tx(() => {
      const tenant = this.p.tenant,
        cutoff = Date.now() - days * 86400000;
      this.db
        .prepare(
          "DELETE FROM inference WHERE tenant=? AND at<? AND id IN (SELECT id FROM completed WHERE tenant=?)",
        )
        .run(tenant, Math.min(cutoff, Date.now() - 32 * 86400000), tenant);
      const ids = this.db
        .prepare(`SELECT w.id FROM work w JOIN completed c USING(tenant,id)
      WHERE w.tenant=? AND c.finished<? AND w.status IN ('done','cancelled','rejected')
      AND NOT EXISTS(SELECT 1 FROM checkpoints p WHERE p.tenant=w.tenant AND p.id=w.id AND p.publishing=1)
      AND c.finished>0 LIMIT 1000`)
        .all(tenant, cutoff);
      for (const row of ids) {
        const id = String(row.id);
        this.clearTeam(id);
        this.db.prepare("DELETE FROM checkpoints WHERE tenant=? AND id=?").run(tenant, id);
        this.db.prepare("UPDATE work SET payload='{}' WHERE tenant=? AND id=?").run(tenant, id);
        this.db.prepare("UPDATE completed SET finished=0 WHERE tenant=? AND id=?").run(tenant, id);
      }
      return ids.length;
    });
  }
  purge() {
    this.tx(() => {
      ok(this.stopped());
      for (const table of ["extensions", "observations", "extension_events"])
        this.db.prepare("DELETE FROM " + table + " WHERE tenant LIKE ?").run("%/" + this.p.tenant);
      this.db.prepare("DELETE FROM github_notices WHERE tenant=?").run(this.p.tenant);
      this.db.prepare("DELETE FROM sessions WHERE tenant=?").run(this.p.tenant);
      this.db.prepare("DELETE FROM concepts WHERE tenant=?").run(this.p.tenant);
      this.db.prepare("DELETE FROM links WHERE tenant=?").run(this.p.tenant);
      this.db.prepare("DELETE FROM plans WHERE tenant=?").run(this.p.tenant);
      this.db.prepare("DELETE FROM polling WHERE tenant=?").run(this.p.tenant);
      this.db.prepare("DELETE FROM snapshots WHERE tenant=?").run(this.p.tenant);
      this.db.prepare("DELETE FROM completed WHERE tenant=?").run(this.p.tenant);
      this.db.prepare("DELETE FROM team_steps WHERE tenant=?").run(this.p.tenant);
      this.db.prepare("DELETE FROM checkpoints WHERE tenant=?").run(this.p.tenant);
      this.db.prepare("DELETE FROM work WHERE tenant=?").run(this.p.tenant);
      this.db.prepare("DELETE FROM capacity WHERE tenant=?").run(this.p.tenant);
      this.db.prepare("DELETE FROM inference WHERE tenant=?").run(this.p.tenant);
      this.db.prepare("DELETE FROM usage WHERE tenant=?").run(this.p.tenant);
      this.db.prepare("DELETE FROM reservations WHERE tenant=?").run(this.p.tenant);
    });
  }
}
