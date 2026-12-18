import type { Engine } from "./review.ts";

export class Exhausted extends Error {
  constructor() {
    super("Model credentials exhausted.");
  }
}
export function ordered(engines: Engine[]): Engine {
  return async (system, data, signal, beforeFallback) => {
    for (const [index, engine] of engines.entries()) {
      signal.throwIfAborted();
      if (index) await beforeFallback?.();
      signal.throwIfAborted();
      try {
        return await engine(system, data, signal);
      } catch (error) {
        if (!(error instanceof Exhausted)) throw error;
      }
    }
    throw new Exhausted();
  };
}

// Decide from the HTTP error envelope only. Never interpret assistant text as a retry instruction.
function quotaFetch(request: typeof fetch, exhausted: () => void, provider: string): typeof fetch {
  return async (input, init) => {
    const response = await request(input, init);
    if (response.status === 402) exhausted();
    else if ([400, 403, 429].includes(response.status)) {
      const reader = response.clone().body?.getReader();
      if (reader)
        try {
          const chunks: Uint8Array[] = [];
          let bytes = 0;
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            bytes += value.length;
            if (bytes > 16384) return response;
            chunks.push(value);
          }
          const { error, base_resp } = JSON.parse(Buffer.concat(chunks).toString());
          const codes = [
            "insufficient_quota",
            "usage_limit_reached",
            "credits_exhausted",
            "insufficient_balance",
            "billing_hard_limit_reached",
          ];
          const numeric = String(error?.code ?? base_resp?.status_code ?? "");
          const glm =
            ["pi/zai", "pi/zai-coding-cn"].includes(provider) &&
            ["1113", "1308", "1310", "1316", "1317"].includes(numeric);
          const mini =
            ["pi/minimax", "pi/minimax-cn"].includes(provider) &&
            ["1008", "2053", "2056"].includes(numeric);
          if (glm || mini || codes.includes(error?.code) || codes.includes(error?.type))
            exhausted();
        } catch {
          /* Unknown failures stay on the current credential. */
        } finally {
          void reader.cancel().catch(() => {});
        }
    }
    return response;
  };
}
export function withQuota(
  factory: (request: typeof fetch) => Engine,
  request: typeof fetch = fetch,
  provider = "",
): Engine {
  return async (system, data, signal) => {
    let exhausted = false;
    const engine = factory(
      quotaFetch(
        request,
        () => {
          exhausted = true;
        },
        provider,
      ),
    );
    try {
      return await engine(system, data, signal);
    } catch (error) {
      signal.throwIfAborted();
      if (exhausted) throw new Exhausted();
      throw error;
    }
  };
}
