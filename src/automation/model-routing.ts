import { randomUUID } from "node:crypto";
import { activeTools, nextTurn } from "../agent-tools.ts";
import { digest } from "../core.ts";
import { scoreCard, specialize, supports } from "../decision.ts";
import { requireValue as ok } from "../github/rest.ts";
import { capacity, Exhausted } from "../provider-credentials.ts";
import { providerNetwork } from "../proxy.ts";
import type { Engine, Usage } from "../review.ts";
import { failureOutcome, responseOutcome } from "../review-errors.ts";
import { TransientRequestError } from "../transient.ts";
import { Deferred, nextOpen } from "./capacity.ts";
import type { GatewayProfile } from "./models.ts";
import type { Job, Queue } from "./queue.ts";
import { accounting, tokenRates } from "./usage.ts";

const minute = 60000;
type Hints = ReturnType<typeof capacity> & {
  latencyMs?: number;
  failures: number;
  exhausted: number;
  balance?: string;
  checked?: number;
};
function read(q: Queue, slot: string): Hints {
  const row = q.db
    .prepare("SELECT hints FROM capacity WHERE tenant=? AND slot=?")
    .get(q.p.tenant, slot);
  return row
    ? JSON.parse(String(row.hints))
    : { ...capacity(new Headers()), failures: 0, exhausted: 0 };
}
function save(q: Queue, slot: string, model: string, h: Hints) {
  q.db
    .prepare("INSERT OR REPLACE INTO capacity VALUES(?,?,?,?,?)")
    .run(
      q.p.tenant,
      slot,
      model,
      JSON.stringify(h),
      Math.max(
        h.low,
        h.blocked,
        h.exhausted,
        h.tokens < 4096 ? h.tokensUntil : 0,
        h.requests <= (q.p.routing?.reserve ?? 0) ? h.requestsUntil : 0,
      ),
    );
}

export async function balance(
  key: string,
  signal: AbortSignal,
  env: NodeJS.ProcessEnv = process.env,
) {
  try {
    const response = await providerNetwork(
      "pi/deepseek",
      () =>
        fetch("https://api.deepseek.com/user/balance", {
          headers: { Authorization: `Bearer ${key}` },
          redirect: "error",
          signal: AbortSignal.any([signal, AbortSignal.timeout(3000)]),
        }),
      env,
    );
    if (!response.ok || !response.body) {
      await response.body?.cancel();
      return;
    }
    const chunks = [];
    let size = 0;
    for await (const chunk of response.body) {
      size += chunk.length;
      if (size > 16384) return;
      chunks.push(chunk);
    }
    const result = JSON.parse(Buffer.concat(chunks).toString());
    if (typeof result?.is_available !== "boolean") return;
    const info = result.balance_infos?.find(
      (x: Record<string, unknown>) =>
        ["CNY", "USD"].includes(String(x.currency)) &&
        typeof x.total_balance === "string" &&
        /^\d{1,14}(\.\d{1,10})?$/.test(x.total_balance),
    );
    return {
      available: result.is_available,
      value: info ? `${info.currency} ${info.total_balance}` : undefined,
    };
  } catch {
    signal.throwIfAborted();
    return;
  }
}

function budget(q: Queue, job: Job, micros: number | null, now: number) {
  const r = q.p.routing;
  if (!r || [r.task, r.day, r.month].every((v) => v === undefined)) return 0;
  if (micros === null) return Infinity;
  const d = new Date(now),
    month = Date.UTC(d.getUTCFullYear(), d.getUTCMonth()),
    day = now - (now % 86400000);
  const sums = q.db
    .prepare(
      `SELECT sum(micros) FILTER(WHERE id=?) task,sum(micros) FILTER(WHERE at>=?) day,sum(micros) FILTER(WHERE at>=?) month FROM inference WHERE tenant=? AND (at>=? OR id=?)`,
    )
    .get(job.id, day, month, q.p.tenant, month, job.id);
  ok(sums);
  if (r.task !== undefined && Number(sums.task) + micros > r.task) return Infinity;
  if (r.month !== undefined && Number(sums.month) + micros > r.month)
    return micros > r.month ? Infinity : Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1);
  if (r.day !== undefined && Number(sums.day) + micros > r.day)
    return micros > r.day ? Infinity : day + 86400000;
  return 0;
}

export function recordVerdict(q: Queue, job: Job, result: "verified" | "regression") {
  q.guard(job);
  ok(q.p.routing?.learn && job.kind === "draft" && !q.p.draftWorkers && !q.p.draftReviewers);
  // Older checkpoints have no attribution. Once labeled, a replay never changes the verdict.
  q.db
    .prepare(`UPDATE inference SET result=? WHERE tenant=? AND id=? AND kind='draft' AND result IN ('ok','invalid-json','refused')
    AND response=(SELECT response FROM checkpoints WHERE tenant=? AND id=?)`)
    .run(result, q.p.tenant, job.id, q.p.tenant, job.id);
}
export function draftCalibration(q: Queue, model: string) {
  const row = q.db
    .prepare(`SELECT count(*) n,sum(result='verified') good FROM
    (SELECT i.result FROM inference i JOIN work w USING(tenant,id)
    WHERE i.tenant=? AND w.revision=? AND i.kind='draft' AND i.model=? AND i.result IN ('verified','regression')
    ORDER BY i.at DESC,i.rowid DESC LIMIT 30)`)
    .get(q.p.tenant, q.p.revision, model);
  ok(row);
  const samples = Number(row.n),
    passed = Number(row.good);
  return { samples, passed, quality: samples >= 5 ? (passed + 4) / (samples + 5) : 0.8 };
}
function quality(q: Queue, job: Job, model: string) {
  if (job.kind === "draft") return draftCalibration(q, model).quality;
  const row = q.db
    .prepare(`SELECT count(*) n, sum(status='done') good FROM
 (SELECT DISTINCT w.id,w.status FROM inference i JOIN work w USING(tenant,id)
 WHERE i.tenant=? AND i.kind=? AND i.model=? AND i.result IN ('ok','invalid-json','refused') AND w.status IN ('done','failed')
 ORDER BY w.created DESC LIMIT 30)`)
    .get(q.p.tenant, job.kind, model);
  return row && Number(row.n) >= 5 ? (Number(row.good) + 4) / (Number(row.n) + 5) : 0.8;
}

function variants(p: GatewayProfile): GatewayProfile[][] {
  if ("agent" in p) return [[p]];
  if (p.credentials) return p.credentials.map((name) => [{ ...p, credentials: [name] }]);
  return (p.secrets ?? [p.secret]).map((secret) =>
    [p.model, ...(p.backupModel ? [p.backupModel] : [])].map((model) => ({
      ...p,
      secret,
      secrets: [secret],
      model,
      backupModel: undefined,
    })),
  );
}
function identity(v: GatewayProfile) {
  const model = `${v.provider}/${v.model}`;
  const key = v.credentials ? v.credentials[0] : v.secret;
  return { model, slot: digest([model, key]) };
}
type Build = (p: GatewayProfile, observe: (h: Headers) => void, record: Usage) => Engine;

export function dispatchEngine(
  q: Queue,
  job: Job,
  primary: GatewayProfile,
  env: NodeJS.ProcessEnv,
  build: Build,
  onResponse?: (row: string) => void,
  monitor?: (status: string, start: number, cost: number | null) => void,
) {
  const { tenant, routing: r } = q.p;
  const rates = tokenRates(env.HEXYBOT_TOKEN_RATES);
  const account = accounting(q, env.HEXYBOT_TOKEN_RATES);
  const pool = [
    primary,
    ...(r && Object.hasOwn(r.fallbacks, primary.profile)
      ? (r.fallbacks[primary.profile] ?? [])
      : []),
  ];
  const run: Engine = async (system, data, signal, authorize) => {
    ok(authorize);
    signal.throwIfAborted();
    const estimate = Buffer.byteLength(system) + Buffer.byteLength(data) + 128;
    const priority =
      job.kind === "draft" || job.payload.task === "fix" || job.payload.routeTask === "fix";
    const tried = new Set<string>();
    let previous: Exhausted | undefined;
    async function choose() {
      signal.throwIfAborted();

      const now = Date.now();
      if (q.cost() >= q.p.maxCalls) throw new Deferred(now - (now % 86400000) + 86400000);
      let retry = Infinity;
      const choices = [];
      for (const p of pool) {
        const card = r?.cards?.[p.profile];
        if (!supports(card, job.kind === "conversation" ? "question" : job.kind, estimate))
          continue;
        const open = nextOpen(r?.windows[p.profile], now);
        if (open > now) {
          retry = Math.min(retry, open);
          continue;
        }
        const included = r?.included.includes(p.profile);
        const groups = variants(p);
        for (const [index, group] of groups.entries()) {
          const options = [];
          for (const v of group) {
            const { model, slot } = identity(v);
            if (tried.has(slot)) continue;
            const h = read(q, slot);
            if (h.exhausted > now) {
              retry = Math.min(retry, h.exhausted);
              continue;
            }
            if (
              r?.checkBalance &&
              v.provider === "pi/deepseek" &&
              (!h.checked || now - h.checked >= 5 * minute)
            ) {
              const token = env[v.secret === "HEXYBOT_MODEL_KEY" ? "HEXYBOT_PI_API_KEY" : v.secret];
              ok(token);
              const check = await balance(token, signal, env);
              h.checked = now;
              h.balance = check?.value;
              if (check?.available === false) h.exhausted = now + 5 * minute;
              save(q, slot, model, h);
              if (h.exhausted > now) {
                retry = Math.min(retry, h.exhausted);
                continue;
              }
            }
            const rate = rates.get(model);
            const micros = included
              ? 0
              : rate
                ? Math.ceil(estimate * rate.input + 4096 * rate.output)
                : null;
            const wait = Math.max(
              h.blocked,
              !priority && h.requests <= (r?.reserve ?? 0) ? h.requestsUntil : 0,
              budget(q, job, micros, now),
            );
            if (wait > now) {
              retry = Math.min(retry, wait);
              options.push(null);
              continue;
            }
            const low = h.low > now || (h.tokensUntil > now && h.tokens < estimate + 4096);
            const score =
              scoreCard(card) +
              (low ? 10 : 0) +
              (included ? 0 : 2) +
              (r?.learn
                ? 1 -
                  quality(q, job, model) +
                  (micros === null ? 0.1 : (0.1 * micros) / (micros + 10000))
                : 0);
            options.push({ v, slot, model, h, rate, micros, included, index, score, group });
          }
          if (!options.length) continue;
          const available = options.filter((x) => x !== null).sort((a, b) => a.score - b.score);
          if (available[0]) choices.push(available[0]);
          // Only confirmed exhaustion permits moving to another credential.
          break;
        }
      }
      choices.sort((a, b) => a.score - b.score);
      const chosen = choices[0];
      if (!chosen) {
        if (previous) throw previous;
        if (Number.isFinite(retry)) throw new Deferred(retry);
        throw Error("Model spending limit or pricing prevents dispatch.");
      }
      return chosen;
    }
    while (true) {
      const chosen = await choose();
      const { v, model, slot, h, rate, micros, index, included } = chosen;
      let row = randomUUID();
      let costMicros: number | null = null;
      const start = Date.now();
      let hints: ReturnType<typeof capacity> | undefined;
      const engine = build(
        v,
        (headers) => {
          hints = capacity(headers, v.provider === "codex");
        },
        (route, input, output) => {
          if (
            ![input, output].every((n) => Number.isSafeInteger(n) && n >= 0 && n <= 100000000) ||
            input + output === 0
          )
            return;
          const cost = included
            ? 0
            : rate
              ? Math.ceil(input * rate.input + output * rate.output)
              : null;
          q.db
            .prepare("UPDATE inference SET input=?,output=?,micros=? WHERE tenant=? AND response=?")
            .run(input, output, cost, tenant, row);
          costMicros = cost;
          account(route, input, output);
        },
      );
      const reserve = async (id: string, amount: number | null) => {
        await authorize();
        signal.throwIfAborted();
        q.reserve(job, () => {
          const at = Date.now();
          if (q.cost() >= q.p.maxCalls) throw new Deferred(at - (at % 86400000) + 86400000);
          const current = read(q, slot);
          const wait = Math.max(
            nextOpen(r?.windows[v.profile], at),
            budget(q, job, amount, at),
            current.exhausted,
            current.blocked,
            !priority && current.requests <= (r?.reserve ?? 0) ? current.requestsUntil : 0,
          );
          if (wait > at) {
            if (Number.isFinite(wait)) throw new Deferred(wait);
            throw Error("Task spending limit reached.");
          }
          q.db
            .prepare("INSERT INTO inference VALUES(?,?,?,?,?,?,?,NULL,NULL,?,'pending',?)")
            .run(
              tenant,
              job.id,
              job.kind,
              model,
              v.profile,
              at,
              amount,
              Number(index > 0 || v.profile !== primary.profile || v.model !== primary.model),
              id,
            );
        });
      };
      await reserve(row, micros);
      const continuation = async (bytes: number) => {
        if (
          !supports(
            r?.cards?.[v.profile],
            job.kind === "conversation" ? "question" : job.kind,
            bytes,
          )
        )
          throw Error("Tool context exceeds route limit.");
        const id = randomUUID();
        await reserve(
          id,
          included ? 0 : rate ? Math.ceil(bytes * rate.input + 4096 * rate.output) : null,
        );
        q.db
          .prepare("UPDATE inference SET result='ok' WHERE tenant=? AND response=?")
          .run(tenant, row);
        monitor?.("ok", start, costMicros);
        row = id;
        costMicros = null;
      };
      const started = performance.now();
      let result = "failed";
      let capacityChanged = false;
      try {
        const scope = activeTools.getStore()?.restrict(data, v.profile);
        const answer = await activeTools.run(scope?.allowed, () =>
          nextTurn.run(continuation, () =>
            specialize(r?.cards?.[v.profile], engine)(system, scope?.data ?? data, signal),
          ),
        );
        signal.throwIfAborted();
        result = responseOutcome(answer, /\bJSON\b/i.test(system));
        onResponse?.(row);
        const elapsed = performance.now() - started;
        Object.assign(h, hints, {
          failures: 0,
          latencyMs: Math.round(0.8 * (h.latencyMs ?? elapsed) + 0.2 * elapsed),
        });
        capacityChanged = true;
        return answer;
      } catch (error) {
        signal.throwIfAborted();
        result = failureOutcome(error);
        if (error instanceof Exhausted) {
          result = "exhausted";
          for (const sibling of chosen.group) {
            const id = identity(sibling);
            save(q, id.slot, id.model, { ...read(q, id.slot), exhausted: Date.now() + 5 * minute });
            tried.add(id.slot);
          }
          previous = error;
          continue;
        } else if (error instanceof TransientRequestError) {
          capacityChanged = true;
          h.failures++;
          h.blocked =
            error.retryAt ??
            Date.now() + Math.min(300000, 15000 * 2 ** Math.min(h.failures - 1, 5));
          if (result === "failed") result = "unavailable";
        }
        throw error;
      } finally {
        q.db
          .prepare("UPDATE inference SET result=? WHERE tenant=? AND response=?")
          .run(result, tenant, row);
        monitor?.(result, start, costMicros);
        if (capacityChanged) save(q, slot, model, h);
      }
    }
  };
  return Object.assign(run, { managesBudget: true });
}
