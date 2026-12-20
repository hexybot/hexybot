import { json, record, secret, send } from "../connectors/http.ts";
import { digest } from "../core.ts";
import { requireValue as ok } from "../github/rest.ts";
import { RejectedContent, scan } from "../security-scan.ts";
import type { Scope } from "./policy.ts";

export const engines = {
  firecrawl: { name: "Firecrawl", key: "FIRECRAWL_API_KEY" },
  serper: { name: "Serper", key: "SERPER_API_KEY" },
  jina: { name: "Jina Search", key: "JINA_API_KEY" },
  parallel: { name: "Parallel Search", key: "PARALLEL_API_KEY" },
  searxng: { name: "SearXNG", key: "SEARXNG_URL" },
  custom: { name: "Self-hosted search adapter", key: "HEXYBOT_CUSTOM_SEARCH_URL" },

  brave: { name: "Brave Search", key: "BRAVE_SEARCH_API_KEY" },
  tavily: { name: "Tavily", key: "TAVILY_API_KEY" },
  exa: { name: "Exa", key: "EXA_API_KEY" },
};
export type Provider = keyof typeof engines;
export function searchOptions({
  providers = ["brave"],
  mode = "fallback",
  cacheSeconds = 0,
  domains = [],
}: Record<string, unknown>) {
  ok(
    Array.isArray(providers) &&
      providers.length &&
      providers.length <= Object.keys(engines).length &&
      new Set(providers).size === providers.length &&
      providers.every((p) => typeof p === "string" && Object.hasOwn(engines, p)),
  );
  ok(mode === "fallback" || mode === "combine");
  ok(
    typeof cacheSeconds === "number" &&
      Number.isInteger(cacheSeconds) &&
      cacheSeconds >= 0 &&
      cacheSeconds <= 3600,
  );
  ok(
    Array.isArray(domains) &&
      domains.length <= 12 &&
      domains.every(
        (d) =>
          typeof d === "string" &&
          d.length <= 253 &&
          /^(?:[a-z0-9][a-z0-9-]*\.)+[a-z]{2,}$/.test(d),
      ),
  );
  return { providers: providers as Provider[], mode, cacheSeconds, domains: domains as string[] };
}
export class LookupLimit extends Error {}
type Hit = { id: string; text: string };

// One cache per repository gateway, never a process-wide or on-disk store.
// Keep sanitized snippets and opaque matching keys only.
export type SearchMonitor = {
  reserve: (provider: Provider) => number | Promise<number>;
  record: (name: string, result: string, start: number, micros: number) => void | Promise<void>;
};
export class SearchCache {
  private loading = new Map<string, Promise<Hit[]>>();
  private rows = new Map<string, { until: number; hits: Hit[] }>();
  monitor?: SearchMonitor;
  observe(monitor: SearchMonitor) {
    const cache = this.fresh();
    cache.rows = this.rows;
    cache.loading = this.loading;
    const local = this.monitor;
    cache.monitor = local
      ? {
          reserve: async (provider) => {
            const localPrice = await local.reserve(provider);
            if (!Number.isFinite(localPrice)) return Infinity;
            return monitor.reserve(provider);
          },
          record: async (...args) => {
            await Promise.allSettled(
              [local, monitor].map(async (observer) => observer.record(...args)),
            );
          },
        }
      : monitor;
    return cache;
  }
  fresh() {
    const cache = new SearchCache(this.now);
    cache.monitor = this.monitor;
    return cache;
  }
  private now: () => number;
  constructor(now = Date.now) {
    this.now = now;
  }
  async read(id: string, seconds: number, load: () => Promise<Hit[]>) {
    if (!seconds) return load();
    const now = this.now();
    for (const [key, row] of this.rows) if (row.until <= now) this.rows.delete(key);
    const saved = this.rows.get(id);
    if (saved) return saved.hits;
    const pending = this.loading.get(id);
    if (pending) return pending;
    const loading = (async () => {
      const hits = await load();
      if (hits.length) {
        const oldest = this.rows.keys().next().value;
        if (this.rows.size >= 128 && oldest) this.rows.delete(oldest);
        this.rows.set(id, { until: this.now() + seconds * 1000, hits });
      }
      return hits;
    })();
    this.loading.set(id, loading);
    try {
      return await loading;
    } finally {
      this.loading.delete(id);
    }
  }
}

async function beforeDeadline<T>(deadline: AbortSignal, run: () => T | Promise<T>) {
  deadline.throwIfAborted();
  let onAbort: () => void = () => {};
  const expired = new Promise<never>((_, reject) => {
    onAbort = () => reject(new LookupLimit());
    deadline.addEventListener("abort", onAbort, { once: true });
  });
  try {
    return await Promise.race([expired, Promise.resolve().then(run)]);
  } finally {
    deadline.removeEventListener("abort", onAbort);
  }
}

export async function recordSearch(
  monitor: SearchMonitor | undefined,
  deadline: AbortSignal,
  ...entry: Parameters<SearchMonitor["record"]>
) {
  if (!monitor || deadline.aborted) return;
  try {
    await beforeDeadline(AbortSignal.any([deadline, AbortSignal.timeout(250)]), () =>
      monitor.record(...entry),
    );
  } catch {
    // Activity reporting must not change the lookup outcome.
  }
}

export function excerpt(value: unknown, key?: string) {
  ok(typeof value === "string" && value.trim());
  if (scan("context", value, key).decision === "block") throw new RejectedContent();
  return value.trim().slice(0, 1400);
}

async function results(provider: Provider, key: string, query: string, request: typeof fetch) {
  if (provider === "brave") {
    const url = new URL("https://api.search.brave.com/res/v1/web/search");
    url.search = new URLSearchParams({
      q: query,
      count: "3",
      text_decorations: "false",
    }).toString();
    const res = await send(request, url, { headers: { "X-Subscription-Token": key } });
    return record(record(await json(res)).web).results;
  }
  if (provider === "searxng" || provider === "custom") {
    const url = URL.parse(key);
    ok(url?.protocol === "https:" && !url.username && !url.password && !url.hash);
    url.searchParams.set("q", query);
    url.searchParams.set("format", "json");
    url.searchParams.set("limit", "3");
    return record(await json(await send(request, url, { headers: { Accept: "application/json" } })))
      .results;
  }
  if (provider === "jina") {
    const res = await send(request, "https://s.jina.ai/" + encodeURIComponent(query), {
      headers: {
        Authorization: "Bearer " + key,
        Accept: "application/json",
        "X-Respond-With": "no-content",
      },
    });
    return record(await json(res)).data;
  }
  if (provider === "firecrawl" || provider === "serper" || provider === "parallel") {
    const spec: { url: string; auth: Record<string, string>; body: object } = {
      firecrawl: {
        url: "https://api.firecrawl.dev/v2/search",
        auth: { Authorization: "Bearer " + key },
        body: { query, limit: 3, sources: ["web"] },
      },
      serper: {
        url: "https://google.serper.dev/search",
        auth: { "X-API-KEY": key },
        body: { q: query, num: 3 },
      },
      parallel: {
        url: "https://api.parallel.ai/v1/search",
        auth: { "x-api-key": key },
        body: { objective: query, search_queries: [query], advanced_settings: { max_results: 3 } },
      },
    }[provider];
    const response = record(
      await json(
        await send(request, spec.url, {
          method: "POST",
          headers: { "Content-Type": "application/json", ...spec.auth },
          body: JSON.stringify(spec.body),
        }),
      ),
    );
    if (provider === "firecrawl")
      return Array.isArray(response.data) ? response.data : record(response.data).web;
    return provider === "serper" ? response.organic : response.results;
  }
  const exa = provider === "exa";
  const res = await send(
    request,
    exa ? "https://api.exa.ai/search" : "https://api.tavily.com/search",
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(exa ? { "x-api-key": key } : { Authorization: "Bearer " + key }),
      },
      body: JSON.stringify(
        exa
          ? { query, numResults: 3, contents: { highlights: true } }
          : {
              query,
              search_depth: "basic",
              max_results: 3,
              include_answer: false,
              include_raw_content: false,
            },
      ),
    },
  );
  return record(await json(res)).results;
}

async function snippets(
  domains: string[],
  provider: Provider,
  key: string,
  query: string,
  request: typeof fetch,
) {
  const rows = await results(provider, key, query, request);
  ok(Array.isArray(rows));
  let rejected = false;
  const hits = new Map<string, Hit>();
  for (const item of rows.slice(0, 3)) {
    try {
      const row = record(item);
      let value: unknown;
      switch (provider) {
        case "brave":
        case "firecrawl":
        case "jina":
          value = row.description ?? row.content ?? row.title;
          break;
        case "serper":
          value = row.snippet;
          break;
        case "exa":
          value = Array.isArray(row.highlights) ? row.highlights.join(" ") : undefined;
          break;
        case "parallel":
          value = Array.isArray(row.excerpts) ? row.excerpts.join(" ") : undefined;
          break;
        default:
          value = row.content;
      }
      const text = excerpt(value, key).slice(0, 460);
      const address = provider === "serper" ? row.link : row.url;
      const url = typeof address === "string" ? URL.parse(address) : null;
      if (
        domains.length &&
        (!url ||
          url.protocol !== "https:" ||
          !domains.some((d) => url.hostname === d || url.hostname.endsWith("." + d)))
      )
        continue;
      if (url) url.hash = "";
      const id = digest(url?.href ?? text);
      if (!hits.has(id)) hits.set(id, { id, text });
    } catch (error) {
      if (error instanceof RejectedContent) rejected = true;
      /* Drop the malformed result alone. */
    }
  }
  if (!hits.size && rejected) throw new RejectedContent();
  return [...hits.values()];
}

export async function search(
  options: ReturnType<typeof searchOptions>,
  scope: Scope,
  query: string,
  env: NodeJS.ProcessEnv,
  request: () => typeof fetch,
  cache: SearchCache,
  deadline: AbortSignal,
) {
  const providers: Provider[] = [];
  let rejected = false;
  let limited = false;
  const ranked = new Map<string, { text: string; score: number; contributors: Set<Provider> }>();
  for (const provider of options.providers) {
    try {
      const key = secret(env, engines[provider].key);
      const id = digest([scope, provider, query, options.cacheSeconds, options.domains, key]);
      const start = Date.now();
      let loaded = false;
      const hits = await cache.read(id, options.cacheSeconds, async () => {
        const fetcher = request();
        const price = (await beforeDeadline(deadline, () => cache.monitor?.reserve(provider))) ?? 0;
        if (!Number.isFinite(price)) throw new LookupLimit();
        loaded = true;
        let status = "failure";
        try {
          const rows = await snippets(options.domains, provider, key, query, fetcher);
          status = rows.length ? "ok" : "empty";
          return rows;
        } finally {
          await recordSearch(cache.monitor, deadline, provider, status, start, price);
        }
      });
      if (!loaded) await recordSearch(cache.monitor, deadline, provider, "hit", start, 0);
      if (!hits.length) continue;
      providers.push(provider);
      // Reciprocal rank fusion. Scores are comparable across engines even
      // when their native relevance scales differ or are absent.
      for (const [index, hit] of hits.entries()) {
        const row = ranked.get(hit.id) ?? {
          text: hit.text,
          score: 0,
          contributors: new Set<Provider>(),
        };
        row.contributors.add(provider);
        row.score += 1 / (61 + index);
        ranked.set(hit.id, row);
      }
      if (options.mode === "fallback") break;
    } catch (error) {
      if (error instanceof RejectedContent) rejected = true;
      if (error instanceof LookupLimit) {
        limited = true;
      }
    }
  }
  if (rejected && !providers.length) throw new RejectedContent();
  if (limited && !providers.length) throw new LookupLimit();
  ok(providers.length);
  const ordered = [...ranked.values()].sort((a, b) => b.score - a.score);
  const kept = [...new Set(ordered.map((row) => row.text))].slice(0, 3);
  const text = kept.join("\n");
  const included = new Set(
    ordered.filter((h) => kept.includes(h.text)).flatMap((h) => [...h.contributors]),
  );
  return { providers: providers.filter((p) => included.has(p)), text };
}
