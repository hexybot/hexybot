import { json, record, secret, send } from "../connectors/http.ts";
import { digest, instructionOverride, riskyText } from "../core.ts";
import { requireValue as ok } from "../github/rest.ts";
import type { Scope } from "./policy.ts";

export const engines = {
  brave: { name: "Brave Search", key: "BRAVE_SEARCH_API_KEY" },
  tavily: { name: "Tavily", key: "TAVILY_API_KEY" },
  exa: { name: "Exa", key: "EXA_API_KEY" },
};
export type Provider = keyof typeof engines;
export function searchOptions({
  providers = ["brave"],
  mode = "fallback",
  cacheSeconds = 0,
}: Record<string, unknown>) {
  ok(
    Array.isArray(providers) &&
      providers.length &&
      providers.length <= 3 &&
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
  return { providers: providers as Provider[], mode, cacheSeconds };
}
export class LookupLimit extends Error {}
type Hit = { id: string; text: string };

// One cache per repository gateway, never a process-wide or on-disk store.
// Keep sanitized snippets and opaque matching keys only.
export class SearchCache {
  private rows = new Map<string, { until: number; hits: Hit[] }>();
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
    const hits = await load();
    if (hits.length) {
      const oldest = this.rows.keys().next().value;
      if (this.rows.size >= 128 && oldest) this.rows.delete(oldest);
      this.rows.set(id, { until: this.now() + seconds * 1000, hits });
    }
    return hits;
  }
}

export function excerpt(value: unknown, key?: string) {
  ok(
    typeof value === "string" &&
      value.trim() &&
      !riskyText.test(value) &&
      !instructionOverride(value),
  );
  if (key) ok(!value.includes(key) && !value.includes(encodeURIComponent(key)));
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

async function snippets(provider: Provider, key: string, query: string, request: typeof fetch) {
  const rows = await results(provider, key, query, request);
  ok(Array.isArray(rows));
  const hits = new Map<string, Hit>();
  for (const item of rows.slice(0, 3)) {
    try {
      const row = record(item);
      const value =
        provider === "brave"
          ? row.description
          : provider === "tavily"
            ? row.content
            : Array.isArray(row.highlights)
              ? row.highlights.join(" ")
              : undefined;
      const text = excerpt(value, key).slice(0, 460);
      const url = typeof row.url === "string" ? URL.parse(row.url) : null;
      if (url) url.hash = "";
      const id = digest(url?.href ?? text);
      if (!hits.has(id)) hits.set(id, { id, text });
    } catch {
      /* Drop the malformed result alone. */
    }
  }
  return [...hits.values()];
}

export async function search(
  options: ReturnType<typeof searchOptions>,
  scope: Scope,
  query: string,
  env: NodeJS.ProcessEnv,
  request: () => typeof fetch,
  cache: SearchCache,
) {
  const providers: Provider[] = [];
  const ranked = new Map<string, { text: string; score: number }>();
  for (const provider of options.providers) {
    try {
      const key = secret(env, engines[provider].key);
      const id = digest([scope, provider, query, options.cacheSeconds, key]);
      const hits = await cache.read(id, options.cacheSeconds, () =>
        snippets(provider, key, query, request()),
      );
      if (!hits.length) continue;
      providers.push(provider);
      // Reciprocal rank fusion. Scores are comparable across engines even
      // when their native relevance scales differ or are absent.
      for (const [index, hit] of hits.entries()) {
        const row = ranked.get(hit.id) ?? { text: hit.text, score: 0 };
        row.score += 1 / (61 + index);
        ranked.set(hit.id, row);
      }
      if (options.mode === "fallback") break;
    } catch (error) {
      if (error instanceof LookupLimit) {
        if (!providers.length) throw error;
        break;
      }
    }
  }
  ok(providers.length);
  const ordered = [...ranked.values()].sort((a, b) => b.score - a.score);
  const text = [...new Set(ordered.map((row) => row.text))].slice(0, 3).join("\n");
  return { providers, text };
}
