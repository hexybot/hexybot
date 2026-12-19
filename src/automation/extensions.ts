import { randomBytes } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { digest } from "../core.ts";
import { object, requireValue as ok, positiveId } from "../github/rest.ts";
import {
  connection,
  type Plan,
  planKnowledge,
  repositorySettings,
  research,
} from "../knowledge/index.ts";
import { labels } from "../knowledge/policy.ts";
import { engines, LookupLimit, type Provider, SearchCache } from "../knowledge/search.ts";
import { learn } from "../learning.ts";
import type { Queue } from "./queue.ts";

type Row = Record<string, unknown>;
const encodeText = (value: unknown) =>
  String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
export class ExtensionPanel {
  private q: Queue;
  private env: NodeJS.ProcessEnv;
  private ledger?: DatabaseSync;
  private tenant: string;
  private owner: number;
  readonly cache = new SearchCache();
  constructor(q: Queue, env: NodeJS.ProcessEnv, ledger?: DatabaseSync) {
    this.q = q;
    this.env = env;
    this.ledger = ledger;
    const owner = object(JSON.parse(env.HEXYBOT_KNOWLEDGE ?? "{}")).ownerId;
    ok(positiveId(owner));
    this.owner = owner;
    this.tenant = `${owner}/${q.p.tenant}`;
    (ledger ?? q.db).exec(
      "CREATE TABLE IF NOT EXISTS search_spend(installation INTEGER, day TEXT,total INTEGER,PRIMARY KEY(installation,day))",
    );
    this.cache.monitor = {
      reserve: (p) => this.reserve(p),
      record: (name, status, start, cost) =>
        this.record(
          name,
          status,
          start,
          this.env.HEXYBOT_SEARCH_BUDGET || status === "hit" ? cost : null,
        ),
    };
  }
  private reserve(provider: Provider) {
    if (!this.env.HEXYBOT_SEARCH_BUDGET) return 0;
    const { dailyMicros, prices } = object(JSON.parse(this.env.HEXYBOT_SEARCH_BUDGET));
    const cost = object(prices)[provider];
    if (!positiveId(cost) || !positiveId(dailyMicros) || cost > dailyMicros)
      throw new LookupLimit();
    const change = (this.ledger ?? this.q.db)
      .prepare(`INSERT INTO search_spend VALUES(?,date('now'),?)
   ON CONFLICT(installation,day) DO UPDATE SET total=total+excluded.total WHERE total<=?`)
      .run(this.q.p.installation, cost, dailyMicros - cost);
    if (!change.changes) throw new LookupLimit();
    return cost;
  }
  record(name: string, result: string, start: number, micros: number | null = null) {
    const db = this.q.db;
    db.prepare("INSERT INTO extension_events VALUES(?,?,?,?,?,?)").run(
      this.tenant,
      name,
      result,
      start,
      Math.max(0, Date.now() - start),
      micros,
    );
    db.prepare(
      "DELETE FROM extension_events WHERE tenant=? AND rowid NOT IN (SELECT rowid FROM extension_events WHERE tenant=? ORDER BY rowid DESC LIMIT 500)",
    ).run(this.tenant, this.tenant);
  }
  private events() {
    return this.q.db
      .prepare("SELECT * FROM extension_events WHERE tenant=? ORDER BY rowid DESC")
      .all(this.tenant);
  }
  traces() {
    const spans = this.events().map((row) => ({
      traceId: randomBytes(16).toString("hex"),
      spanId: randomBytes(8).toString("hex"),
      name: "hexybot." + row.name,
      startTimeUnixNano: String(BigInt(Number(row.start)) * 1000000n),
      endTimeUnixNano: String(BigInt(Number(row.start) + Number(row.duration)) * 1000000n),
      attributes: [
        { key: "result", value: { stringValue: String(row.result) } },
        ...(row.micros === null
          ? []
          : [{ key: "cost.micros", value: { intValue: String(row.micros) } }]),
      ],
    }));
    return {
      resourceSpans: [
        {
          resource: { attributes: [{ key: "service.name", value: { stringValue: "hexybot" } }] },
          scopeSpans: [{ scope: { name: "hexybot.gateway" }, spans }],
        },
      ],
    };
  }
  private get(k: string) {
    return this.q.db.prepare("SELECT v FROM extensions WHERE tenant=? AND k=?").get(this.tenant, k)
      ?.v;
  }
  private set(k: string, value: string) {
    this.q.db.prepare("INSERT OR REPLACE INTO extensions VALUES(?,?,?)").run(this.tenant, k, value);
  }
  private proposed() {
    const rows = this.q.db
      .prepare(
        "SELECT pr,topic,outcome,at FROM observations WHERE tenant=? AND at>? ORDER BY topic,pr LIMIT 5001",
      )
      .all(this.tenant, Date.now() - 90 * 86400000);
    return learn(
      rows.map((row) => ({ ...row, ownerId: this.owner, repoId: this.q.p.repoId })),
      this.owner,
      this.q.p.repoId,
    );
  }
  revision() {
    return digest(this.proposed());
  }
  profile() {
    const next = this.proposed();
    if (this.get("approved") !== digest(next)) next.rules = [];
    return next;
  }
  private plans() {
    const config = JSON.parse(this.env.HEXYBOT_KNOWLEDGE ?? "{}");
    return (["work", "question"] as const).map((task) =>
      planKnowledge(
        config,
        { ownerId: this.owner, repoId: this.q.p.repoId, private: true },
        task,
        undefined,
        repositorySettings(this.env),
      ),
    );
  }
  private entries() {
    return [
      ...new Map(
        this.plans()
          .flatMap((p) => p.entries)
          .map((s) => [s.id, s]),
      ).values(),
    ];
  }
  filter(plan: Plan) {
    ok(plan.scope.ownerId === this.owner && plan.scope.repoId === this.q.p.repoId);
    return { ...plan, entries: plan.entries.filter((s) => this.get("off/" + s.id) !== "1") };
  }
  change(form: URLSearchParams) {
    const action = form.get("action");
    if (action === "feedback") {
      const pr = Number(form.get("pr")),
        topic = form.get("topic"),
        outcome = form.get("outcome"),
        at = Date.now();
      learn(
        [{ pr, topic, outcome, at, ownerId: this.owner, repoId: this.q.p.repoId }],
        this.owner,
        this.q.p.repoId,
        at,
      );
      ok(topic && outcome);
      this.q.db
        .prepare("DELETE FROM observations WHERE tenant=? AND at<=?")
        .run(this.tenant, at - 90 * 86400000);
      ok(
        Number(
          this.q.db
            .prepare(
              "SELECT count(*) n FROM observations WHERE tenant=? AND NOT (pr=? AND topic=?)",
            )
            .get(this.tenant, pr, topic)?.n,
        ) < 5000,
      );
      this.q.db
        .prepare("INSERT OR REPLACE INTO observations VALUES(?,?,?,?,?)")
        .run(this.tenant, pr, topic, outcome, at);
    } else if (action === "promote" || action === "revoke") {
      ok(action === "revoke" || form.get("revision") === this.revision());
      this.set("approved", action === "promote" ? this.revision() : "");
    } else {
      const source = form.get("source");
      ok(
        (action === "disable" || action === "enable") &&
          this.entries().some((e) => e.id === source),
      );
      this.set("off/" + source, action === "disable" ? "1" : "0");
    }
  }
  async test(id: string, request: typeof fetch = fetch, cache = this.cache) {
    for (const raw of this.plans()) {
      const plan = this.filter(raw);
      const entry = plan.entries.find((e) => e.id === id);
      if (!entry) continue;
      ok(plan.maxLookups && entry.kind !== "skill");
      const info = await research({ ...plan, entries: [entry] }, this.env, request, cache.fresh());
      return info.usage[0]?.status;
    }
    throw Error("No approved connection");
  }
  async verify(repo: Row) {
    ok(
      repo.id === this.q.p.repoId && repo.private === true && object(repo.owner).id === this.owner,
    );
  }
  html(form: (buttons: string) => string = () => "", root = "/operator") {
    const events = this.events();
    const config = JSON.parse(this.env.HEXYBOT_KNOWLEDGE ?? "{}");
    const local = JSON.parse(this.env.HEXYBOT_REPOSITORY_KNOWLEDGE || "{}");
    const values = (use: unknown) => Object.values(object(use ?? {}));
    const cards = this.entries()
      .map((s) => {
        const disabled = this.get("off/" + s.id) === "1";
        const source = values(local.use).includes(s.id)
          ? "Repository selection"
          : values(config.repositories[this.q.p.repoId]?.use).includes(s.id)
            ? "Repository policy"
            : "Organization default";
        let access = "Local text";
        if (s.kind === "web" && "search" in s && s.search)
          access = s.search.providers
            .map(
              (p) =>
                engines[p].name + (this.env[engines[p].key] ? " · configured" : " · missing key"),
            )
            .join(", ");
        else if (s.kind === "context7")
          access = this.env.CONTEXT7_API_KEY ? "API key configured" : "Missing key";
        else if (s.kind === "deepwiki") access = "Anonymous public lookup";
        else if (s.kind !== "skill") {
          try {
            const grant = connection(
              s,
              { ownerId: this.owner, repoId: this.q.p.repoId, private: true },
              this.env,
            );
            const localGrant = Object.hasOwn(
              JSON.parse(this.env.HEXYBOT_REPOSITORY_MCP_CONNECTIONS || "{}"),
              s.id,
            );
            access = `${localGrant ? "Repository" : "Shared"} · ${grant.oauth ? "OAuth" : "Bearer"} · ${grant.tool}`;
          } catch {
            access = "Missing or invalid grant";
          }
        }
        const last = events.find((e) => e.name === "source." + s.id);
        return `<article class="box"><small>${source}</small><h3>${labels[s.kind]} · ${s.id}</h3><p>${encodeText(access)}</p><p>${encodeText(s.tasks.join(", "))} · ${encodeText(s.paths.join(", ") || "All approved paths")}</p><p>${disabled ? "Disabled" : encodeText(last?.result ?? "No reads yet")}</p>${form(`<input type="hidden" name="source" value="${s.id}"><button name="action" value="${disabled ? "enable" : "disable"}">${disabled ? "Enable" : "Disable"}</button> ${disabled || s.kind === "skill" ? "" : '<button name="action" value="probe">Test read</button>'}`)}</article>`;
      })
      .join("");
    const active = this.profile().rules.length;
    const rules = this.proposed().rules.map(
      (r) =>
        `${r.topic} · ${r.confirmed ? "check closely" : "verify existing guards"} · expires ${new Date(r.expires).toISOString().slice(0, 10)}`,
    );
    const stats = Object.entries(engines)
      .map(([id, e]) => {
        const rows = events.filter((x) => x.name === id);
        return `<tr><td>${e.name}</td><td>${encodeText(rows[0]?.result ?? "—")}</td><td>${rows.filter((r) => r.result === "hit").length} cache hits</td><td>${this.env.HEXYBOT_SEARCH_BUDGET ? rows.reduce((n, r) => n + Number(r.micros), 0) : "Unpriced"}</td></tr>`;
      })
      .join("");
    return `<section id="extensions" class="view" tabindex="-1"><h2>Knowledge &amp; Extensions</h2><p>Private gateway permissions · ${this.plans()[0]?.maxLookups} lookups per task. Test reads use the approved query and may incur charges.</p><div class="cards">${cards || "No selected gateway sources."}</div><h3>Search health</h3><p>Last 500 events · estimated costs in USD millionths</p><div class="scroll"><table><tr><th>Provider</th><th>Latest</th><th>Cache</th><th>Cost</th></tr>${stats}</table></div><a href="${root}/traces">Download OTLP JSON</a><h3>Review feedback · ${active} active rules</h3>${form(`<label>PR <input required type="number" min="1" name="pr"></label> <select aria-label="Topic" name="topic">${["retries", "isolation", "compatibility", "concurrency", "tests"].map((k) => "<option>" + k + "</option>").join("")}</select> <select aria-label="Outcome" name="outcome"><option>confirmed</option><option>dismissed</option></select> <button name="action" value="feedback">Record outcome</button>`)}<p>${rules.join("<br>") || "Three matching outcomes on distinct PRs are needed."}</p>${form(`<input type="hidden" name="revision" value="${this.revision()}"><button name="action" value="promote">Approve reminders</button> <button name="action" value="revoke">Revoke</button>`)}</section>`;
  }
}
